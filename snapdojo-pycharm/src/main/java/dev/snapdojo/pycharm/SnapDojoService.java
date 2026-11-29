package dev.snapdojo.pycharm;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.intellij.notification.NotificationGroupManager;
import com.intellij.notification.NotificationType;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.components.Service;
import com.intellij.openapi.diagnostic.Logger;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.progress.ProgressIndicator;
import com.intellij.openapi.progress.Task;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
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
    private final Map<Long, String> lastUploaded = new ConcurrentHashMap<>();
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
        com.intellij.openapi.util.Disposer.register(parent, () -> listeners.remove(r));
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
        uploadAllChanged(true);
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
    }

    public void selectClass(long classId) {
        if (!isLoggedIn()) return;
        if (classDetail != null && classDetail.getAsJsonObject("class").get("id").getAsLong() == classId) return;
        async("Loading class…", () -> {
            classDetail = client.classDetail(classId);
            selected = null;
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
            Path file = ensureLocal(a, false);
            openInEditor(file);
        });
    }

    /** Replaces the local file with what's on the server (after asking). */
    public void reloadFromServer(Assignment a) {
        int ok = Messages.showYesNoDialog(project,
                "Replace your local main.py for “" + a.title + "” with the version saved on SnapDojo?\nLocal changes that weren't saved to SnapDojo will be lost.",
                "Reload from SnapDojo", "Reload", "Cancel", Messages.getWarningIcon());
        if (ok != Messages.YES) return;
        async("Downloading…", () -> {
            Path file = ensureLocal(a, true);
            VirtualFile vf = LocalFileSystem.getInstance().refreshAndFindFileByNioFile(file);
            if (vf != null) {
                ApplicationManager.getApplication().invokeAndWait(() -> {
                    Document d = FileDocumentManager.getInstance().getCachedDocument(vf);
                    if (d != null) FileDocumentManager.getInstance().reloadFromDisk(d);
                });
            }
            openInEditor(file);
        });
    }

    private Path ensureLocal(Assignment a, boolean overwrite) throws IOException {
        Path folder = folderFor(a);
        Path file = folder.resolve(Workspace.MAIN_FILE);
        Workspace.writeMeta(folder, a, client.baseUrl());
        if (overwrite || !Files.exists(file)) {
            String code = client.project(a.id);
            if (code == null || code.isBlank()) code = defaultCode(a);
            Files.writeString(file, code, StandardCharsets.UTF_8);
            lastUploaded.put(a.id, code);
        } else {
            lastUploaded.putIfAbsent(a.id, ""); // unknown server copy: the next autosave uploads it
        }
        known.put(a.id, a);
        LocalFileSystem.getInstance().refreshAndFindFileByNioFile(folder);
        return file;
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

    // ---------- save / turn in ----------
    public void save(Assignment a, boolean submit) {
        async(submit ? "Turning in…" : "Saving…", () -> {
            JsonObject r = upload(a, submit);
            if (r == null) { error = "Open the project first — there is no main.py for it yet."; return; }
            loadAssignment(a.id);
            if (submit) {
                int awarded = Assignment.num(r, "awarded", 0);
                notify(awarded > 0 ? "📬 Turned in “" + a.title + "” — +" + awarded + " points! ⭐" : "📬 Turned in “" + a.title + "”. Your teacher will take a look 👀",
                        NotificationType.INFORMATION);
                loadClasses(a.classId); // points changed
            } else {
                notify("💾 Saved “" + a.title + "” to SnapDojo", NotificationType.INFORMATION);
            }
        });
    }

    private @Nullable JsonObject upload(Assignment a, boolean submit) throws IOException {
        String code = currentCode(a);
        if (code == null) return null;
        JsonObject r = client.saveSubmission(a.id, code, thumbnail(code), submit);
        lastUploaded.put(a.id, code);
        return r;
    }

    private void autosaveTick() {
        try {
            uploadAllChanged(false);
        } catch (Throwable t) {
            LOG.info("SnapDojo autosave failed", t);
        }
    }

    /** The teacher's 🔄 Sync: for every project opened here, check whether a save was requested and upload now. */
    private void syncTick() {
        SnapDojoClient c = client;
        if (c == null) return;
        for (Assignment a : known.values()) {
            if (!a.isPython() || !lastUploaded.containsKey(a.id)) continue; // only projects opened in this IDE
            try {
                if (!c.saveRequested(a.id)) continue;
                String code = currentCode(a);
                if (code == null) code = lastUploaded.get(a.id);
                c.saveSubmission(a.id, code, thumbnail(code), false); // even when unchanged: it tells the teacher it's current
                lastUploaded.put(a.id, code);
                notify("👀 Your teacher is looking at “" + a.title + "” (your latest code was saved).", NotificationType.INFORMATION);
            } catch (SnapDojoClient.ApiException e) {
                if (e.isUnauthorized()) return;
                LOG.info("SnapDojo sync of " + a.id + " failed: " + e.getMessage());
            } catch (Throwable t) {
                LOG.info("SnapDojo sync of " + a.id + " failed: " + t.getMessage());
            }
        }
    }

    /** Uploads every opened assignment whose code changed since the last upload (autosave every minute). */
    private void uploadAllChanged(boolean onPooledThread) {
        SnapDojoClient c = client;
        if (c == null) return;
        Runnable work = () -> {
            for (Assignment a : known.values()) {
                if (!a.isPython()) continue;
                try {
                    String code = currentCode(a);
                    if (code != null && !code.equals(lastUploaded.get(a.id)) && lastUploaded.containsKey(a.id)) {
                        c.saveSubmission(a.id, code, thumbnail(code), false);
                        lastUploaded.put(a.id, code);
                    }
                } catch (IOException e) {
                    LOG.info("SnapDojo autosave of " + a.id + " failed: " + e.getMessage());
                }
            }
        };
        if (onPooledThread) ApplicationManager.getApplication().executeOnPooledThread(work); else work.run();
    }

    // ---------- run ----------
    public void run(Assignment a) {
        String python = PythonRunner.findPython(project);
        if (python == null) { noPython(); return; }
        async("Starting…", () -> {
            Path file = ensureLocal(a, false);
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
                    Path file = ensureLocal(a, false);
                    saveDocument(file);
                    int timeout = Math.max(1, SnapDojoSettings.get().getState().testTimeoutSeconds);
                    List<PythonRunner.TestRun> runs = new ArrayList<>();
                    for (int i = 0; i < a.tests.size(); i++) {
                        indicator.checkCanceled();
                        indicator.setFraction((double) i / a.tests.size());
                        indicator.setText2("Test " + (i + 1) + " of " + a.tests.size());
                        runs.add(PythonRunner.runWithInput(python, file, a.tests.get(i).input(), timeout));
                    }
                    // results are stored on the submission, so make sure it exists and is current
                    upload(a, false);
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
            g.setColor(new Color(0x0d1117));
            g.fillRect(0, 0, 320, 240);
            g.setFont(new Font(Font.MONOSPACED, Font.PLAIN, 11));
            String[] lines = code.split("\n", -1);
            for (int i = 0; i < Math.min(17, lines.length); i++) {
                String l = lines[i].replace("\t", "    ");
                g.setColor(l.trim().startsWith("#") ? new Color(0x8b949e) : new Color(0x7ee787));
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
