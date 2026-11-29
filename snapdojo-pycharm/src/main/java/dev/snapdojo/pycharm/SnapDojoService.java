package dev.snapdojo.pycharm;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.intellij.notification.Notification;
import com.intellij.notification.NotificationAction;
import com.intellij.notification.NotificationGroupManager;
import com.intellij.notification.NotificationType;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.command.WriteCommandAction;
import com.intellij.openapi.components.Service;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.progress.ProgressIndicator;
import com.intellij.openapi.progress.Task;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.util.Computable;
import com.intellij.openapi.util.Disposer;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import com.intellij.openapi.vfs.LocalFileSystem;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.ui.EditorNotifications;
import com.intellij.util.concurrency.AppExecutorUtil;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import javax.imageio.ImageIO;
import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/** Per-project SnapDojo state and actions: session, classes, assignments, local files, run, tests, turn in. */
@Service(Service.Level.PROJECT)
public final class SnapDojoService implements Disposable {
    private static final Logger LOG = Logger.getInstance(SnapDojoService.class);

    public enum TestStatus { PASS, FAIL, ERROR }

    public record TestResult(Assignment.Test test, PythonRunner.TestRun run, TestStatus status) {}

    public record TestReport(long assignmentId, List<TestResult> results, long finishedAt) {
        public long passed() { return results.stream().filter(r -> r.status() == TestStatus.PASS).count(); }
    }

    private final Project project;
    private final List<Runnable> listeners = new CopyOnWriteArrayList<>();
    private final Set<Long> conflicts = ConcurrentHashMap.newKeySet();   // told the student, waiting for their choice
    private final Set<Long> unloadable = ConcurrentHashMap.newKeySet();  // open folders this student can't access
    private final Map<Long, Assignment> known = new ConcurrentHashMap<>();
    private final ScheduledFuture<?> autosave;
    private final ScheduledFuture<?> syncPoll;

    private volatile SnapDojoClient client;
    private volatile JsonObject user;
    private volatile List<JsonObject> classes = List.of();
    private volatile JsonObject classDetail;
    private volatile Assignment selected;
    private volatile TestReport lastReport;
    private volatile JsonObject hints;      // GET /hints reply for `selected`
    private volatile long hintsFor = -1;
    private volatile String busy;
    private volatile String error;
    private volatile boolean initialized;

    public SnapDojoService(Project project) {
        this.project = project;
        autosave = AppExecutorUtil.getAppScheduledExecutorService()
                .scheduleWithFixedDelay(this::autosaveTick, 60, 60, TimeUnit.SECONDS);
        syncPoll = AppExecutorUtil.getAppScheduledExecutorService()
                .scheduleWithFixedDelay(this::syncTick, 4, 4, TimeUnit.SECONDS);
    }

    public static SnapDojoService get(Project project) { return project.getService(SnapDojoService.class); }

    @Override public void dispose() { autosave.cancel(false); syncPoll.cancel(false); }

    // ---------- state for the UI ----------
    public boolean isLoggedIn() { return user != null && client != null; }
    public boolean isInitialized() { return initialized; }
    public @Nullable JsonObject user() { return user; }
    public List<JsonObject> classes() { return classes; }
    public @Nullable JsonObject classDetail() { return classDetail; }
    public @Nullable Assignment selected() { return selected; }
    public @Nullable TestReport lastReport() { return lastReport; }
    /** Hints of the selected project, or null if not loaded. */
    public @Nullable JsonObject hints() { return selected != null && hintsFor == selected.id ? hints : null; }
    public @Nullable String busy() { return busy; }
    public @Nullable String error() { return error; }
    public String serverUrl() { return client != null ? client.baseUrl() : SnapDojoClient.normalize(SnapDojoSettings.get().getState().serverUrl); }
    public @Nullable Assignment known(long aid) { return known.get(aid); }

    public void addListener(Runnable r, Disposable parent) {
        listeners.add(r);
        Disposer.register(parent, () -> listeners.remove(r));
    }

    private void changed() {
        ApplicationManager.getApplication().invokeLater(() -> {
            for (Runnable r : listeners) r.run();
            EditorNotifications.getInstance(project).updateAllNotifications();
        }, ModalityState.any(), project.getDisposed());
    }

    private interface Job { void run() throws Exception; }

    /** Runs network work on a pooled thread, with a "busy" message and error reporting. */
    private void async(String what, Job job) {
        busy = what;
        error = null;
        changed();
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try {
                job.run();
            } catch (SnapDojoClient.ApiException e) {
                if (e.isUnauthorized() && client != null && client.token() != null) {
                    sessionExpired();
                } else {
                    error = e.getMessage();
                }
            } catch (Exception e) {
                LOG.info(e);
                error = e.getMessage() != null ? e.getMessage() : e.toString();
            } finally {
                busy = null;
                changed();
            }
        });
    }

    // ---------- session ----------
    /** Restores the saved session (if any) when the tool window opens. */
    public void init() {
        if (initialized) return;
        initialized = true;
        async("Connecting…", () -> {
            SnapDojoSettings.S s = SnapDojoSettings.get().getState();
            String token = SnapDojoSettings.get().loadToken();
            if (token == null || token.isEmpty()) return;
            SnapDojoClient c = new SnapDojoClient(s.serverUrl, token);
            JsonElement u = c.me().get("user");
            if (u == null || u.isJsonNull()) { SnapDojoSettings.get().storeToken(null); return; }
            client = c;
            user = u.getAsJsonObject();
            loadClasses();
        });
    }

    public void login(String server, String code) {
        async("Logging in…", () -> {
            SnapDojoSettings.S s = SnapDojoSettings.get().getState();
            SnapDojoClient c = new SnapDojoClient(server, null);
            JsonObject r = c.loginStudent(code);
            s.serverUrl = c.baseUrl();
            SnapDojoSettings.get().storeToken(c.token());
            user = r.getAsJsonObject("user");
            s.userName = Assignment.str(user, "name");
            client = c;
            loadClasses();
        });
    }

    public void logout() {
        Session session = session();
        List<Assignment> open = List.copyOf(known.values()); // clearSession() empties `known` before the upload runs
        if (session != null) ApplicationManager.getApplication().executeOnPooledThread(() -> uploadChanged(session, open));
        ApplicationManager.getApplication().executeOnPooledThread(() -> SnapDojoSettings.get().storeToken(null));
        clearSession();
        changed();
    }

    private void sessionExpired() {
        ApplicationManager.getApplication().executeOnPooledThread(() -> SnapDojoSettings.get().storeToken(null));
        clearSession();
        error = "Your session has expired — please log in again.";
    }

    private void clearSession() {
        client = null;
        user = null;
        classes = List.of();
        classDetail = null;
        selected = null;
        lastReport = null;
        hints = null;
        hintsFor = -1;
        known.clear();
        conflicts.clear();
        unloadable.clear();
        unread.clear();
        chat = null;
        chatRequest = -1;
    }

    // ---------- classes & assignments ----------
    public void refresh() {
        if (!isLoggedIn()) return;
        long cid = classDetail != null ? classDetail.getAsJsonObject("class").get("id").getAsLong() : -1;
        long aid = selected != null ? selected.id : -1;
        async("Refreshing…", () -> {
            loadClasses(cid);
            if (aid >= 0) loadAssignment(aid);
        });
    }

    private void loadClasses() throws IOException { loadClasses(-1); }

    private void loadClasses(long preferred) throws IOException {
        List<JsonObject> list = new ArrayList<>();
        for (JsonElement e : client.classes()) list.add(e.getAsJsonObject());
        classes = List.copyOf(list);
        if (list.isEmpty()) { classDetail = null; return; }
        long cid = list.stream().anyMatch(c -> c.get("id").getAsLong() == preferred) ? preferred : list.get(0).get("id").getAsLong();
        classDetail = client.classDetail(cid);
        takeUnread(classDetail);
    }

    public void selectClass(long classId) {
        if (!isLoggedIn()) return;
        if (classDetail != null && classDetail.getAsJsonObject("class").get("id").getAsLong() == classId) return;
        async("Loading class…", () -> {
            classDetail = client.classDetail(classId);
            selected = null;
            takeUnread(classDetail);
        });
    }

    public void selectAssignment(long aid) {
        if (!isLoggedIn()) return;
        if (selected != null && selected.id == aid) return;
        async("Loading project…", () -> loadAssignment(aid));
    }

    private Assignment loadAssignment(long aid) throws IOException {
        Assignment a = Assignment.fromJson(client.assignment(aid));
        known.put(a.id, a);
        if (lastReport != null && lastReport.assignmentId() != aid) lastReport = null;
        selected = a;
        loadHints(a);
        return a;
    }

    // ---------- hints ----------
    private void loadHints(Assignment a) {
        if (!a.isPython() || a.tests.isEmpty()) { hints = null; hintsFor = -1; return; }
        try { hints = client.hints(a.id); hintsFor = a.id; }
        catch (IOException e) { LOG.info("hints: " + e.getMessage()); } // hints are optional (older server, no AI)
    }

    /** Asks for the next hint; the server checks it's unlocked and picks the level the teacher allows. */
    public void askHint(Assignment a) {
        async("Thinking of a hint…", () -> {
            JsonObject r = client.requestHint(a.id);
            hints = r; hintsFor = a.id;
        });
    }

    public void rateHint(Assignment a, long hintId, Boolean helpful) {
        async("Saving…", () -> { client.rateHint(hintId, helpful); loadHints(a); });
    }

    // ---------- chat with the teacher ----------
    /** One project's thread, oldest message first. */
    public record Chat(long assignmentId, List<JsonObject> messages) {}

    private final Map<Long, Integer> unread = new ConcurrentHashMap<>();
    private final List<Runnable> chatListeners = new CopyOnWriteArrayList<>();
    private final AtomicBoolean chatPolling = new AtomicBoolean();
    private final AtomicBoolean unreadPolling = new AtomicBoolean();
    private volatile Chat chat;
    private volatile long chatRequest = -1; // project whose chat the panel should show

    public @Nullable Chat chat() { return chat; }
    public int unread(long aid) { return unread.getOrDefault(aid, 0); }

    public void addChatListener(Runnable r, Disposable parent) {
        chatListeners.add(r);
        Disposer.register(parent, () -> chatListeners.remove(r));
    }

    private void chatChanged() {
        ApplicationManager.getApplication().invokeLater(() -> chatListeners.forEach(Runnable::run), ModalityState.any(), project.getDisposed());
    }

    /** Shows the tool window on a project's chat. */
    public void openChat(long aid) {
        chatRequest = aid;
        ToolWindow tw = ToolWindowManager.getInstance(project).getToolWindow("SnapDojo");
        if (tw == null) return;
        tw.activate(() -> {
            if (selected != null && selected.id == aid) changed(); else selectAssignment(aid);
        });
    }

    /** True once after openChat(), when that project is the one on screen. */
    public boolean takeChatRequest(long aid) {
        if (chatRequest != aid) return false;
        chatRequest = -1;
        return true;
    }

    /** Reloads a thread. visible: the student is looking at it, so the teacher's messages count as read. */
    public void refreshChat(long aid, boolean visible) {
        SnapDojoClient c = client;
        if (c == null || !chatPolling.compareAndSet(false, true)) return;
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try {
                loadChat(c, aid, visible);
            } catch (IOException e) {
                LOG.info("SnapDojo chat: " + e.getMessage()); // tried again in a few seconds
            } finally {
                chatPolling.set(false);
            }
        });
    }

    private void loadChat(SnapDojoClient c, long aid, boolean visible) throws IOException {
        JsonObject r = c.messages(aid, visible);
        if (client != c) return; // logged out meanwhile
        List<JsonObject> messages = new ArrayList<>();
        for (JsonElement e : r.getAsJsonArray("messages")) messages.add(e.getAsJsonObject());
        Chat fresh = new Chat(aid, List.copyOf(messages));
        boolean newThread = !fresh.equals(chat);
        chat = fresh;
        boolean newCount = setUnread(aid, Assignment.num(r, "unread", 0), !visible);
        if (newThread || newCount) chatChanged();
    }

    /** onDone gets null once the message is sent, else why it wasn't (both on the UI thread). */
    public void sendMessage(long aid, String text, Consumer<@Nullable String> onDone) {
        SnapDojoClient c = client;
        if (c == null) return;
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            String failure = null;
            try {
                c.sendMessage(aid, text);
            } catch (IOException e) {
                failure = e.getMessage();
            }
            String result = failure;
            ApplicationManager.getApplication().invokeLater(() -> onDone.accept(result), ModalityState.any(), project.getDisposed());
            if (failure == null) {
                try { loadChat(c, aid, true); } catch (IOException e) { LOG.info("SnapDojo chat: " + e.getMessage()); }
            }
        });
    }

    /** Checks the current class for new messages from the teacher. */
    public void refreshUnread() {
        SnapDojoClient c = client;
        JsonObject detail = classDetail;
        if (c == null || detail == null || !unreadPolling.compareAndSet(false, true)) return;
        long cid = detail.getAsJsonObject("class").get("id").getAsLong();
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try {
                JsonObject fresh = c.classDetail(cid);
                if (client == c) takeUnread(fresh);
            } catch (IOException e) {
                LOG.info("SnapDojo unread messages: " + e.getMessage());
            } finally {
                unreadPolling.set(false);
            }
        });
    }

    private void takeUnread(JsonObject detail) {
        if (!detail.has("assignments")) return;
        boolean any = false;
        for (JsonElement e : detail.getAsJsonArray("assignments")) {
            JsonObject a = e.getAsJsonObject();
            any |= setUnread(a.get("id").getAsLong(), Assignment.num(a, "unread", 0), true);
        }
        if (any) chatChanged();
    }

    /** Returns whether the count changed; announce: tell the student when it went up. */
    private boolean setUnread(long aid, int count, boolean announce) {
        Integer before = count > 0 ? unread.put(aid, count) : unread.remove(aid);
        int old = before == null ? 0 : before;
        if (announce && count > old) {
            Notification n = NotificationGroupManager.getInstance().getNotificationGroup("SnapDojo")
                    .createNotification("💬 Your teacher sent you a message" + titleOf(aid) + ".", NotificationType.INFORMATION);
            n.addAction(NotificationAction.createSimpleExpiring("Open chat", () -> openChat(aid)));
            n.notify(project);
        }
        if (count != old) ApplicationManager.getApplication().invokeLater(
                () -> EditorNotifications.getInstance(project).updateAllNotifications(), ModalityState.any(), project.getDisposed());
        return count != old;
    }

    private String titleOf(long aid) {
        Assignment a = known.get(aid);
        if (a != null) return " about “" + a.title + "”";
        JsonObject detail = classDetail;
        if (detail != null && detail.has("assignments")) for (JsonElement e : detail.getAsJsonArray("assignments")) {
            JsonObject o = e.getAsJsonObject();
            if (o.get("id").getAsLong() == aid) return " about “" + Assignment.str(o, "title") + "”";
        }
        return "";
    }

    // ---------- local files ----------
    /** The folder of an assignment: an existing one (even after a rename on the server) or the default. */
    public Path folderFor(Assignment a) {
        Path root = Workspace.root(project);
        String suffix = "-" + a.id;
        if (Files.isDirectory(root)) {
            try (DirectoryStream<Path> classes = Files.newDirectoryStream(root, Files::isDirectory)) {
                for (Path c : classes) {
                    try (DirectoryStream<Path> projects = Files.newDirectoryStream(c, Files::isDirectory)) {
                        for (Path p : projects) {
                            if (p.getFileName().toString().endsWith(suffix) && Files.exists(p.resolve(Workspace.META_FILE))) return p;
                        }
                    }
                }
            } catch (IOException ignored) {
            }
        }
        return Workspace.folderFor(project, a);
    }

    public Path mainFile(Assignment a) { return folderFor(a).resolve(Workspace.MAIN_FILE); }

    /** Opens the assignment's main.py in the editor, downloading the saved work / starter the first time. */
    public void open(Assignment a) {
        async("Opening " + a.title + "…", () -> {
            Session s = requireSession();
            Path file = mainFile(a);
            if (Files.exists(file)) {
                ensureLocal(s, a);
                try {
                    syncInteractive(s, a, false, false);
                } catch (SnapDojoClient.ApiException e) {
                    throw e;
                } catch (IOException e) {
                    LOG.info("SnapDojo: opening the local copy of " + a.id + ": " + e.getMessage()); // offline
                }
            } else {
                ensureLocal(s, a);
            }
            openInEditor(file);
        });
    }

    /** Replaces the local file with what's on the server (after asking). */
    public void reloadFromServer(Assignment a) {
        int ok = Messages.showYesNoDialog(project,
                "Replace your local main.py for “" + a.title + "” with the version saved on SnapDojo?\nA backup of your local file is kept in the project folder.",
                "Reload from SnapDojo", "Reload", "Cancel", Messages.getWarningIcon());
        if (ok != Messages.YES) return;
        async("Downloading…", () -> {
            Session s = requireSession();
            Path file = ensureLocal(s, a);
            synchronized (this) { takeServerCopy(s, a, serverCode(s, a)); }
            openInEditor(file);
        });
    }

    /** Makes sure the project folder and main.py exist; an existing main.py is left as it is. */
    private synchronized Path ensureLocal(Session s, Assignment a) throws IOException {
        Path folder = folderFor(a);
        Path file = folder.resolve(Workspace.MAIN_FILE);
        Workspace.writeMeta(folder, a, s.client().baseUrl());
        if (!Files.exists(file)) {
            String code = serverCode(s, a);
            Files.writeString(file, code, StandardCharsets.UTF_8);
            LocalSync.write(folder, s.owner(), code);
        }
        known.put(a.id, a);
        LocalFileSystem.getInstance().refreshAndFindFileByNioFile(folder);
        return file;
    }

    private String serverCode(Session s, Assignment a) throws IOException {
        String code = s.client().project(a.id);
        return code == null || code.isBlank() ? defaultCode(a) : code;
    }

    private static String defaultCode(Assignment a) {
        return "# " + a.title + "\n# Write your Python program here, then press ▶ Run or 🧪 Run tests in the SnapDojo panel.\n\n";
    }

    private void openInEditor(Path file) {
        VirtualFile vf = LocalFileSystem.getInstance().refreshAndFindFileByNioFile(file);
        if (vf == null) return;
        ApplicationManager.getApplication().invokeLater(() -> new com.intellij.openapi.fileEditor.OpenFileDescriptor(project, vf).navigate(true),
                ModalityState.nonModal(), project.getDisposed());
    }

    /** Current code of an assignment: the editor's text if it is open (even unsaved), else the file on disk. */
    private @Nullable String currentCode(Assignment a) throws IOException {
        Path file = mainFile(a);
        VirtualFile vf = LocalFileSystem.getInstance().findFileByNioFile(file);
        if (vf != null) {
            String text = ApplicationManager.getApplication().runReadAction((com.intellij.openapi.util.Computable<String>) () -> {
                Document d = FileDocumentManager.getInstance().getCachedDocument(vf);
                return d != null ? d.getText() : null;
            });
            if (text != null) return text;
        }
        return Files.exists(file) ? Files.readString(file, StandardCharsets.UTF_8) : null;
    }

    private void saveDocument(Path file) {
        VirtualFile vf = LocalFileSystem.getInstance().findFileByNioFile(file);
        if (vf == null) return;
        ApplicationManager.getApplication().invokeAndWait(() -> {
            Document d = FileDocumentManager.getInstance().getCachedDocument(vf);
            if (d != null) FileDocumentManager.getInstance().saveDocument(d);
        }, ModalityState.any());
    }

    // ---------- sync with the server ----------
    private record Session(SnapDojoClient client, String owner) {}

    private @Nullable Session session() {
        SnapDojoClient c = client;
        JsonObject u = user;
        return c == null || u == null ? null : new Session(c, c.baseUrl() + "#" + u.get("id").getAsLong());
    }

    private Session requireSession() throws IOException {
        Session s = session();
        if (s == null) throw new IOException("Log in to SnapDojo first.");
        return s;
    }

    private enum Outcome { DONE, CONFLICT, NO_FILE, EDITING }

    /** reply: the server's answer if the code was uploaded; server: its copy before that. */
    private record SyncResult(Outcome outcome, @Nullable JsonObject reply, @Nullable String server) {}

    /**
     * Brings main.py and the server copy together without discarding changes on either side.
     * forceUpload saves even when nothing changed (turn in, teacher's 🔄 Sync, before judging tests).
     */
    private synchronized SyncResult reconcile(Session s, Assignment a, boolean forceUpload, boolean submit) throws IOException {
        String code = currentCode(a);
        if (code == null) return new SyncResult(Outcome.NO_FILE, null, null);
        Path folder = folderFor(a);
        String server = serverCode(s, a);
        LocalSync.State state = LocalSync.read(folder);
        boolean differs = !LocalSync.normalize(code).equals(LocalSync.normalize(server));
        boolean hasSubmission = differs && Assignment.fromJson(s.client().assignment(a.id)).submission != null;
        LocalSync.Action action = LocalSync.decide(code, server, state, s.owner(), hasSubmission);
        if (action == LocalSync.Action.CONFLICT) return new SyncResult(Outcome.CONFLICT, null, server);
        if (action == LocalSync.Action.PULL) {
            if (!replaceLocal(a, code, server)) return new SyncResult(Outcome.EDITING, null, server);
            code = server;
            notify("⬇ “" + a.title + "” was updated with the newer version saved on SnapDojo.", NotificationType.INFORMATION);
        }
        JsonObject reply = null;
        if (forceUpload || action == LocalSync.Action.PUSH) reply = s.client().saveSubmission(a.id, code, thumbnail(code), submit);
        LocalSync.write(folder, s.owner(), code);
        conflicts.remove(a.id);
        return new SyncResult(Outcome.DONE, reply, server);
    }

    /** reconcile(), asking the student which version to keep if both changed. Call off the UI thread. */
    private SyncResult syncInteractive(Session s, Assignment a, boolean forceUpload, boolean submit) throws IOException {
        SyncResult r = reconcile(s, a, forceUpload, submit);
        if (r.outcome() != Outcome.CONFLICT) return r;
        int[] choice = {Messages.CANCEL};
        ApplicationManager.getApplication().invokeAndWait(() -> choice[0] = Messages.showYesNoCancelDialog(project,
                "main.py for “" + a.title + "” is different from the version saved on SnapDojo (for example, edited in the browser).\n"
                        + "Which one do you want to keep? The other one is saved as a backup file in the project folder.",
                "Two Versions of Your Code", "Keep This IDE's", "Use SnapDojo's", "Decide Later", Messages.getWarningIcon()),
                ModalityState.nonModal());
        if (choice[0] != Messages.YES && choice[0] != Messages.NO) {
            conflicts.add(a.id);
            return r;
        }
        synchronized (this) {
            String server = serverCode(s, a);
            if (choice[0] == Messages.YES) {
                LocalSync.backup(folderFor(a), server);
                LocalSync.write(folderFor(a), s.owner(), server); // only the local side counts as changed now
            } else {
                takeServerCopy(s, a, server);
            }
        }
        return reconcile(s, a, forceUpload, submit);
    }

    /** Overwrites main.py with the server's code, backing up what was there. */
    private void takeServerCopy(Session s, Assignment a, String server) throws IOException {
        String local = currentCode(a);
        if (local == null) return;
        if (!LocalSync.normalize(local).equals(LocalSync.normalize(server))) {
            LocalSync.backup(folderFor(a), local);
            if (!replaceLocal(a, local, server)) throw new IOException("main.py changed while downloading. Try again.");
        }
        LocalSync.write(folderFor(a), s.owner(), server);
        conflicts.remove(a.id);
    }

    /** Writes code into main.py, unless it no longer holds `expected` (the student typed in the meantime). */
    private boolean replaceLocal(Assignment a, String expected, String code) throws IOException {
        Path file = mainFile(a);
        VirtualFile vf = LocalFileSystem.getInstance().refreshAndFindFileByNioFile(file);
        if (vf == null) return false;
        boolean[] replaced = {false};
        ApplicationManager.getApplication().invokeAndWait(() -> WriteCommandAction.runWriteCommandAction(project, () -> {
            Document d = FileDocumentManager.getInstance().getDocument(vf);
            if (d == null || !d.getText().equals(LocalSync.normalize(expected))) return;
            d.setText(LocalSync.normalize(code));
            FileDocumentManager.getInstance().saveDocument(d);
            replaced[0] = true;
        }), ModalityState.nonModal());
        return replaced[0];
    }

    /** For background saves: report a conflict once, and leave both versions alone until the student chooses. */
    private void reportConflict(Assignment a) {
        if (!conflicts.add(a.id)) return;
        Notification n = NotificationGroupManager.getInstance().getNotificationGroup("SnapDojo").createNotification(
                "“" + a.title + "” has different code here and on SnapDojo, so it is not being saved automatically.", NotificationType.WARNING);
        n.addAction(NotificationAction.createSimpleExpiring("Choose a version…", () -> async("Saving…", () -> {
            syncInteractive(requireSession(), a, false, false);
        })));
        n.notify(project);
    }

    // ---------- save / turn in ----------
    public void save(Assignment a, boolean submit) {
        async(submit ? "Turning in…" : "Saving…", () -> {
            SyncResult r = syncInteractive(requireSession(), a, true, submit);
            if (r.outcome() == Outcome.NO_FILE) { error = "Open the project first — there is no main.py for it yet."; return; }
            if (r.outcome() != Outcome.DONE || r.reply() == null) { error = submit ? "Not turned in." : "Not saved."; return; }
            loadAssignment(a.id);
            if (submit) {
                int awarded = Assignment.num(r.reply(), "awarded", 0);
                notify(awarded > 0 ? "📬 Turned in “" + a.title + "” — +" + awarded + " points! ⭐" : "📬 Turned in “" + a.title + "”. Your teacher will take a look 👀",
                        NotificationType.INFORMATION);
                loadClasses(a.classId); // points changed
            } else {
                notify("💾 Saved “" + a.title + "” to SnapDojo", NotificationType.INFORMATION);
            }
        });
    }

    private void autosaveTick() {
        try {
            Session s = session();
            if (s != null) uploadChanged(s, known.values());
        } catch (Throwable t) {
            LOG.info("SnapDojo autosave failed", t);
        }
    }

    /** Whether this student's code is in the folder and may be saved in the background. */
    private boolean belongsTo(Session s, Assignment a) throws IOException {
        if (!a.isPython() || !Files.exists(mainFile(a))) return false;
        LocalSync.State state = LocalSync.read(folderFor(a));
        return state == null || state.owner().equals(s.owner());
    }

    /** Saves every local project whose code changed since the last sync (autosave every minute, and on logout). */
    private void uploadChanged(Session s, Collection<Assignment> assignments) {
        for (Assignment a : assignments) {
            try {
                if (!belongsTo(s, a)) continue;
                String code = currentCode(a);
                if (code == null || code.isBlank()) continue;
                LocalSync.State state = LocalSync.read(folderFor(a));
                if (state != null && state.hash().equals(LocalSync.hash(code))) continue;
                if (reconcile(s, a, false, false).outcome() == Outcome.CONFLICT) reportConflict(a);
            } catch (IOException e) {
                LOG.info("SnapDojo autosave of " + a.id + " failed: " + e.getMessage());
            }
        }
    }

    /**
     * Projects whose main.py is open in the editor (e.g. tabs restored after a restart) are autosaved and synced
     * without the student having to pick them in the panel first.
     */
    private void adoptOpenFiles(Session s) {
        List<Long> ids = ApplicationManager.getApplication().runReadAction((Computable<List<Long>>) () -> {
            List<Long> found = new ArrayList<>();
            if (project.isDisposed()) return found;
            for (VirtualFile f : FileEditorManager.getInstance(project).getOpenFiles()) {
                if (!Workspace.MAIN_FILE.equals(f.getName()) || !s.client().baseUrl().equals(Workspace.serverFor(f))) continue;
                long aid = Workspace.assignmentIdFor(f);
                if (aid >= 0) found.add(aid);
            }
            return found;
        });
        for (long aid : ids) {
            if (known.containsKey(aid) || unloadable.contains(aid)) continue;
            try {
                Assignment a = Assignment.fromJson(s.client().assignment(aid));
                if (client != s.client()) return; // logged out meanwhile
                known.put(a.id, a);
                changed();
            } catch (SnapDojoClient.ApiException e) {
                if (e.status == 403 || e.status == 404) unloadable.add(aid);
            } catch (IOException e) {
                LOG.info("SnapDojo: couldn't load open project " + aid + ": " + e.getMessage());
            }
        }
    }

    /** The teacher's 🔄 Sync: for every project here, check whether a save was requested and upload now. */
    private void syncTick() {
        try {
            Session s = session();
            if (s == null) return;
            adoptOpenFiles(s);
            for (Assignment a : known.values()) {
                try {
                    if (!belongsTo(s, a) || !s.client().saveRequested(a.id)) continue;
                    // uploads even when unchanged: it tells the teacher the copy is current
                    Outcome o = reconcile(s, a, true, false).outcome();
                    if (o == Outcome.CONFLICT) reportConflict(a);
                    else if (o == Outcome.DONE) notify("👀 Your teacher is looking at “" + a.title + "” (your latest code was saved).", NotificationType.INFORMATION);
                } catch (SnapDojoClient.ApiException e) {
                    if (e.isUnauthorized()) return;
                    LOG.info("SnapDojo sync of " + a.id + " failed: " + e.getMessage());
                } catch (IOException e) {
                    LOG.info("SnapDojo sync of " + a.id + " failed: " + e.getMessage());
                }
            }
        } catch (Throwable t) {
            LOG.info("SnapDojo sync failed", t); // a throwing task would stop being scheduled
        }
    }

    // ---------- run ----------
    public void run(Assignment a) {
        String python = PythonRunner.findPython(project);
        if (python == null) { noPython(); return; }
        async("Starting…", () -> {
            Path file = ensureLocal(requireSession(), a);
            saveDocument(file);
            ApplicationManager.getApplication().invokeLater(() -> {
                try {
                    PythonRunner.runInConsole(project, python, file, a.title, () -> run(a));
                } catch (Exception e) {
                    notify("Couldn't start Python: " + e.getMessage(), NotificationType.ERROR);
                }
            }, ModalityState.nonModal(), project.getDisposed());
        });
    }

    private void noPython() {
        notify("No Python interpreter found. Set one for this project (Settings → Project → Python Interpreter) "
                + "or in Settings → Tools → SnapDojo.", NotificationType.ERROR);
    }

    // ---------- tests ----------
    /** Runs every test locally, then lets the server judge them (and remember the score for the teacher). */
    public void runTests(Assignment a) {
        if (a.tests.isEmpty()) { notify("This project has no tests.", NotificationType.INFORMATION); return; }
        String python = PythonRunner.findPython(project);
        if (python == null) { noPython(); return; }
        busy = "Running tests…";
        changed();
        new Task.Backgroundable(project, "SnapDojo: running tests for “" + a.title + "”", true) {
            @Override public void run(@NotNull ProgressIndicator indicator) {
                try {
                    Session session = requireSession();
                    Path file = ensureLocal(session, a);
                    saveDocument(file);
                    // settle differences with the server first, so the tests run on the code that gets saved
                    if (syncInteractive(session, a, false, false).outcome() != Outcome.DONE) { error = "Tests not run."; return; }
                    int timeout = Math.max(1, SnapDojoSettings.get().getState().testTimeoutSeconds);
                    List<PythonRunner.TestRun> runs = new ArrayList<>();
                    for (int i = 0; i < a.tests.size(); i++) {
                        indicator.checkCanceled();
                        indicator.setFraction((double) i / a.tests.size());
                        indicator.setText2("Test " + (i + 1) + " of " + a.tests.size());
                        runs.add(PythonRunner.runWithInput(python, file, a.tests.get(i).input(), timeout));
                    }
                    // results are stored on the submission, so make sure it exists and is current
                    if (syncInteractive(session, a, true, false).outcome() != Outcome.DONE) { error = "Results not sent."; return; }
                    List<SnapDojoClient.TestOutput> outs = new ArrayList<>();
                    for (int i = 0; i < runs.size(); i++) outs.add(new SnapDojoClient.TestOutput(a.tests.get(i).id(), runs.get(i).output(), runs.get(i).error()));
                    Map<Integer, Boolean> verdict = new HashMap<>();
                    JsonArray judged = client.check(a.id, outs);
                    for (JsonElement e : judged) verdict.put(e.getAsJsonObject().get("id").getAsInt(), e.getAsJsonObject().get("pass").getAsBoolean());
                    List<TestResult> results = new ArrayList<>();
                    for (int i = 0; i < runs.size(); i++) {
                        Assignment.Test t = a.tests.get(i);
                        PythonRunner.TestRun r = runs.get(i);
                        boolean pass = verdict.getOrDefault(t.id(),
                                !r.error() && t.hasExpected() && normOut(r.output()).equals(normOut(t.expected())));
                        results.add(new TestResult(t, r, pass ? TestStatus.PASS : r.error() ? TestStatus.ERROR : TestStatus.FAIL));
                    }
                    TestReport report = new TestReport(a.id, List.copyOf(results), System.currentTimeMillis());
                    lastReport = report;
                    loadAssignment(a.id);
                    long passed = report.passed();
                    SnapDojoService.this.notify(passed == results.size()
                                    ? "🎉 All " + passed + " tests passed for “" + a.title + "”!"
                                    : "🧪 " + passed + "/" + results.size() + " tests passed for “" + a.title + "”. See the Tests tab in the SnapDojo panel.",
                            passed == results.size() ? NotificationType.INFORMATION : NotificationType.WARNING);
                } catch (com.intellij.openapi.progress.ProcessCanceledException e) {
                    throw e;
                } catch (SnapDojoClient.ApiException e) {
                    if (e.isUnauthorized()) sessionExpired(); else error = e.getMessage();
                } catch (Exception e) {
                    LOG.info(e);
                    error = e.getMessage() != null ? e.getMessage() : e.toString();
                }
            }

            @Override public void onFinished() {
                busy = null;
                changed();
            }
        }.queue();
    }

    /** Same rule as the server: compare line by line, ignoring trailing spaces and trailing blank lines. */
    public static String normOut(String s) {
        String[] lines = (s == null ? "" : s).replace("\r\n", "\n").replace('\r', '\n').split("\n", -1);
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < lines.length; i++) {
            if (i > 0) b.append('\n');
            b.append(lines[i].replaceAll("\\s+$", ""));
        }
        return b.toString().replaceAll("\n+$", "");
    }

    // ---------- helpers ----------
    public void notify(String text, NotificationType type) {
        NotificationGroupManager.getInstance().getNotificationGroup("SnapDojo").createNotification(text, type).notify(project);
    }

    /** A small picture of the code (shown in the teacher's gallery and the class story), like the web editor makes. */
    static @Nullable String thumbnail(String code) {
        try {
            BufferedImage img = new BufferedImage(320, 240, BufferedImage.TYPE_INT_RGB);
            Graphics2D g = img.createGraphics();
            g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
            g.setColor(new Color(0x24132e));
            g.fillRect(0, 0, 320, 240);
            g.setFont(new Font(Font.MONOSPACED, Font.PLAIN, 11));
            String[] lines = code.split("\n", -1);
            for (int i = 0; i < Math.min(17, lines.length); i++) {
                String l = lines[i].replace("\t", "    ");
                g.setColor(l.trim().startsWith("#") ? new Color(0x7fbcf9) : Color.WHITE);
                g.drawString(l.length() > 52 ? l.substring(0, 52) : l, 10, 18 + i * 13);
            }
            g.dispose();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            ImageIO.write(img, "png", out);
            return "data:image/png;base64," + Base64.getEncoder().encodeToString(out.toByteArray());
        } catch (Exception | Error e) {
            return null;
        }
    }
}
