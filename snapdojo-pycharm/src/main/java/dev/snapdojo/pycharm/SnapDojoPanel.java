package dev.snapdojo.pycharm;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.intellij.icons.AllIcons;
import com.intellij.ide.BrowserUtil;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.actionSystem.*;
import com.intellij.openapi.options.ShowSettingsUtil;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.ComboBox;
import com.intellij.openapi.ui.SimpleToolWindowPanel;
import com.intellij.ui.*;
import com.intellij.ui.components.*;
import com.intellij.util.text.DateFormatUtil;
import com.intellij.util.ui.FormBuilder;
import com.intellij.util.ui.HTMLEditorKitBuilder;
import com.intellij.util.ui.JBUI;
import com.intellij.util.ui.UIUtil;
import com.intellij.util.ui.WrapLayout;
import org.jetbrains.annotations.NotNull;

import javax.swing.*;
import javax.swing.event.HyperlinkEvent;
import java.awt.*;
import java.awt.event.ActionEvent;
import java.awt.event.InputEvent;
import java.awt.event.KeyEvent;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.List;
import java.util.Objects;

/** The SnapDojo tool window: log in with a student code, pick a class and project, run / test / turn in. */
public final class SnapDojoPanel extends SimpleToolWindowPanel implements Disposable {
    private final Project project;
    private final SnapDojoService svc;
    private final CardLayout cards = new CardLayout();
    private final JPanel root = new JPanel(cards);

    // login card
    private final JBTextField serverField = new JBTextField();
    private final JBTextField codeField = new JBTextField();
    private final JButton loginButton = new JButton("Log in");
    private final JBLabel loginStatus = new JBLabel();

    // main card
    private final JBLabel hello = new JBLabel();
    private final ComboBox<JsonObject> classCombo = new ComboBox<>();
    private final JBList<JsonObject> projectList = new JBList<>();
    private final JEditorPane details = html();
    private final JEditorPane testsPane = html();
    private final JBTabbedPane tabs = new JBTabbedPane();
    private static final int CHAT_TAB = 2, MAX_MESSAGE = 1000;
    private final JEditorPane chatPane = html();
    private final JBTextArea chatInput = new JBTextArea(2, 20);
    private final JButton sendBtn = new JButton("Send");
    private final JBLabel chatError = new JBLabel();
    private final Map<Long, String> drafts = new HashMap<>(); // unsent text, per project
    private long chatShown = -1;
    private String chatHtml = "";
    private boolean sending;
    private int ticks;
    private final javax.swing.Timer chatTimer = new javax.swing.Timer(4000, e -> pollChat());
    private final JButton openBtn = new JButton("Open", AllIcons.Actions.MenuOpen);
    private final JButton runBtn = new JButton("Run", AllIcons.Actions.Execute);
    private final JButton testBtn = new JButton("Run tests", AllIcons.RunConfigurations.TestState.Run);
    private final JButton saveBtn = new JButton("Save", AllIcons.Actions.MenuSaveall);
    private final JButton submitBtn = new JButton("Turn in", AllIcons.Actions.Upload);
    private final JButton browserBtn = new JButton("Open in browser", AllIcons.General.Web);
    private final JBLabel status = new JBLabel();
    private boolean updating;

    public SnapDojoPanel(Project project) {
        super(true, true);
        this.project = project;
        this.svc = SnapDojoService.get(project);
        root.add(buildLogin(), "login");
        root.add(buildMain(), "main");
        root.add(centered(new JBLabel("Connecting to AulaHack…")), "loading");
        setContent(root);
        svc.addListener(this::render, this);
        svc.addChatListener(this::renderChat, this);
        svc.init();
        render();
        chatTimer.start();
    }

    @Override public void dispose() { chatTimer.stop(); }

    // ---------- building ----------
    private JComponent buildLogin() {
        serverField.setText(SnapDojoSettings.get().getState().serverUrl);
        serverField.getEmptyText().setText("http://localhost:3000");
        codeField.getEmptyText().setText("e.g. K7QMZP");
        codeField.setFont(codeField.getFont().deriveFont(Font.BOLD, codeField.getFont().getSize() + 4f));
        loginStatus.setForeground(JBColor.RED);
        loginStatus.setAllowAutoWrapping(true);
        Runnable doLogin = () -> {
            String code = codeField.getText().trim();
            if (code.isEmpty()) { loginStatus.setText("Type the login code your teacher gave you."); return; }
            svc.login(serverField.getText(), code);
        };
        loginButton.addActionListener(e -> doLogin.run());
        codeField.addActionListener(e -> doLogin.run());
        JBLabel title = new JBLabel("AulaHack");
        title.setFont(JBUI.Fonts.label(22f).asBold());
        title.setIcon(IconLoaderHolder.LOGO);
        JBLabel intro = new JBLabel("<html>Log in with your <b>student code</b> to open your class projects, run them, check the tests and turn them in.</html>");
        intro.setAllowAutoWrapping(true);
        JPanel form = FormBuilder.createFormBuilder()
                .addComponent(title)
                .addVerticalGap(6)
                .addComponent(intro)
                .addVerticalGap(12)
                .addLabeledComponent("Classroom server:", serverField, true)
                .addLabeledComponent("Your login code:", codeField, true)
                .addVerticalGap(8)
                .addComponent(loginButton)
                .addComponent(loginStatus)
                .getPanel();
        form.setBorder(JBUI.Borders.empty(16));
        JPanel wrap = new JPanel(new BorderLayout());
        wrap.add(form, BorderLayout.NORTH);
        return new JBScrollPane(wrap);
    }

    private JComponent buildMain() {
        // header: who + class picker + toolbar
        hello.setBorder(JBUI.Borders.empty(6, 8, 2, 8));
        hello.setFont(JBUI.Fonts.label().asBold());
        classCombo.setRenderer(new ColoredListCellRenderer<>() {
            @Override protected void customizeCellRenderer(@NotNull JList<? extends JsonObject> list, JsonObject c, int index, boolean selected, boolean focus) {
                if (c == null) return;
                append(Assignment.str(c, "name"));
                if (c.has("my_points")) append("   ⭐ " + c.get("my_points").getAsInt() + " points", SimpleTextAttributes.GRAYED_ATTRIBUTES);
            }
        });
        classCombo.addActionListener(e -> {
            if (updating) return;
            JsonObject c = (JsonObject) classCombo.getSelectedItem();
            if (c != null) svc.selectClass(c.get("id").getAsLong());
        });
        DefaultActionGroup group = new DefaultActionGroup();
        group.add(new DumbAwareAction("Refresh", "Reload classes and projects", AllIcons.Actions.Refresh) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) { svc.refresh(); }
        });
        group.add(new DumbAwareAction("Open AulaHack in Browser", null, AllIcons.General.Web) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) { BrowserUtil.browse(svc.serverUrl()); }
        });
        group.add(new DumbAwareAction("AulaHack Settings", "Python interpreter and test timeout", AllIcons.General.Settings) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) {
                ShowSettingsUtil.getInstance().showSettingsDialog(project, SnapDojoConfigurable.class);
            }
        });
        group.add(new DumbAwareAction("Log Out", null, AllIcons.Actions.Exit) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) { svc.logout(); }
        });
        ActionToolbar tb = ActionManager.getInstance().createActionToolbar("SnapDojo", group, true);
        tb.setTargetComponent(this);
        JPanel classRow = new JPanel(new BorderLayout(JBUI.scale(6), 0));
        classRow.setBorder(JBUI.Borders.empty(2, 8, 6, 4));
        classRow.add(classCombo, BorderLayout.CENTER);
        classRow.add(tb.getComponent(), BorderLayout.EAST);
        JPanel header = new JPanel(new BorderLayout());
        header.add(hello, BorderLayout.NORTH);
        header.add(classRow, BorderLayout.SOUTH);

        // project list
        projectList.setCellRenderer(new ColoredListCellRenderer<>() {
            @Override protected void customizeCellRenderer(@NotNull JList<? extends JsonObject> list, JsonObject a, int index, boolean selected, boolean focus) {
                String mode = Assignment.str(a, "mode");
                setIcon("python".equals(mode) ? AllIcons.Nodes.Console : AllIcons.General.Web);
                append(Assignment.str(a, "title"), "python".equals(mode) ? SimpleTextAttributes.REGULAR_BOLD_ATTRIBUTES : SimpleTextAttributes.REGULAR_ATTRIBUTES);
                append("  " + modeLabel(mode), SimpleTextAttributes.GRAYED_SMALL_ATTRIBUTES);
                int unread = svc.unread(a.get("id").getAsLong());
                if (unread > 0) append("  💬 " + unread + " new", SimpleTextAttributes.REGULAR_BOLD_ATTRIBUTES);
                String st = Assignment.str(a, "my_status");
                SimpleTextAttributes attr = switch (st) {
                    case "reviewed" -> new SimpleTextAttributes(SimpleTextAttributes.STYLE_SMALLER, JBColor.namedColor("Label.successForeground", new JBColor(0x1a7f37, 0x57ab5a)));
                    case "submitted" -> new SimpleTextAttributes(SimpleTextAttributes.STYLE_SMALLER, JBColor.BLUE);
                    default -> SimpleTextAttributes.GRAYED_SMALL_ATTRIBUTES;
                };
                append("  " + switch (st) { case "reviewed" -> "✔ Reviewed"; case "submitted" -> "Turned in"; case "draft" -> "In progress"; default -> "To do"; }, attr);
            }
        });
        projectList.getEmptyText().setText("No projects in this class yet");
        projectList.addListSelectionListener(e -> {
            if (updating || e.getValueIsAdjusting()) return;
            JsonObject a = projectList.getSelectedValue();
            if (a != null) svc.selectAssignment(a.get("id").getAsLong());
        });
        new DoubleClickListener() {
            @Override protected boolean onDoubleClick(@NotNull java.awt.event.MouseEvent e) {
                Assignment a = svc.selected();
                if (a != null && a.isPython()) svc.open(a);
                return true;
            }
        }.installOn(projectList);

        tabs.addTab("Project", new JBScrollPane(details));
        tabs.addTab("Tests", new JBScrollPane(testsPane));
        tabs.addTab("Chat", buildChat());
        tabs.addChangeListener(e -> { if (tabs.getSelectedIndex() == CHAT_TAB) SwingUtilities.invokeLater(this::pollChat); });

        // action buttons
        openBtn.setToolTipText("Open main.py in the editor (downloads your saved work the first time)");
        runBtn.setToolTipText("Run main.py in the Run window — type answers for input() there");
        testBtn.setToolTipText("Run the teacher's tests against your program");
        saveBtn.setToolTipText("Save your code to AulaHack (also happens automatically every minute)");
        submitBtn.setToolTipText("Turn in your project to your teacher");
        browserBtn.setToolTipText("This project isn't a Python project: open it in AulaHack in the browser");
        openBtn.addActionListener(e -> withSelected(svc::open));
        runBtn.addActionListener(e -> withSelected(svc::run));
        testBtn.addActionListener(e -> withSelected(a -> { tabs.setSelectedIndex(1); svc.runTests(a); }));
        saveBtn.addActionListener(e -> withSelected(a -> svc.save(a, false)));
        submitBtn.addActionListener(e -> withSelected(a -> svc.save(a, true)));
        browserBtn.addActionListener(e -> withSelected(a -> BrowserUtil.browse(svc.serverUrl() + "/#/work/" + a.id)));
        JPanel buttons = new JPanel(new WrapLayout(FlowLayout.LEFT, JBUI.scale(4), JBUI.scale(4)));
        for (JButton b : List.of(openBtn, runBtn, testBtn, saveBtn, submitBtn, browserBtn)) buttons.add(b);

        status.setBorder(JBUI.Borders.empty(2, 8, 4, 8));
        status.setAllowAutoWrapping(true);

        JPanel bottom = new JPanel(new BorderLayout());
        bottom.add(buttons, BorderLayout.NORTH);
        bottom.add(tabs, BorderLayout.CENTER);

        OnePixelSplitter split = new OnePixelSplitter(true, "SnapDojo.split", 0.35f);
        split.setFirstComponent(new JBScrollPane(projectList));
        split.setSecondComponent(bottom);

        JPanel main = new JPanel(new BorderLayout());
        main.add(header, BorderLayout.NORTH);
        main.add(split, BorderLayout.CENTER);
        main.add(status, BorderLayout.SOUTH);
        return main;
    }

    private void withSelected(java.util.function.Consumer<Assignment> f) {
        Assignment a = svc.selected();
        if (a != null) f.accept(a);
    }

    // ---------- rendering ----------
    private void render() {
        updating = true;
        try {
            String busy = svc.busy(), err = svc.error();
            if (!svc.isLoggedIn()) {
                drafts.clear(); // the next student must not see them
                chatShown = -1;
                chatInput.setText("");
                boolean connecting = busy != null && busy.startsWith("Connecting");
                cards.show(root, connecting ? "loading" : "login");
                loginButton.setEnabled(busy == null);
                loginButton.setText(busy != null ? busy : "Log in");
                loginStatus.setText(err != null ? err : "");
                return;
            }
            cards.show(root, "main");
            JsonObject u = svc.user();
            hello.setText("Hi, " + Assignment.str(Objects.requireNonNull(u), "name") + "! 👋");

            // classes
            List<JsonObject> classes = svc.classes();
            JsonObject detail = svc.classDetail();
            long cid = detail != null ? detail.getAsJsonObject("class").get("id").getAsLong() : -1;
            DefaultComboBoxModel<JsonObject> cm = new DefaultComboBoxModel<>();
            JsonObject sel = null;
            for (JsonObject c : classes) { cm.addElement(c); if (c.get("id").getAsLong() == cid) sel = c; }
            classCombo.setModel(cm);
            if (sel != null) classCombo.setSelectedItem(sel);
            classCombo.setVisible(!classes.isEmpty());

            // projects
            List<JsonObject> items = new ArrayList<>();
            if (detail != null && detail.has("assignments")) for (JsonElement e : detail.getAsJsonArray("assignments")) items.add(e.getAsJsonObject());
            // Python projects first: those are the ones you can do in PyCharm
            items.sort((x, y) -> Boolean.compare(!"python".equals(Assignment.str(x, "mode")), !"python".equals(Assignment.str(y, "mode"))));
            projectList.setModel(new CollectionListModel<>(items));
            projectList.getEmptyText().setText(classes.isEmpty() ? "You're not in any class yet" : "No projects in this class yet");
            Assignment a = svc.selected();
            if (a != null) {
                for (int i = 0; i < items.size(); i++) if (items.get(i).get("id").getAsLong() == a.id) projectList.setSelectedIndex(i);
            }

            boolean idle = busy == null;
            boolean py = a != null && a.isPython();
            for (JButton b : List.of(openBtn, runBtn, saveBtn, submitBtn)) { b.setVisible(a == null || py); b.setEnabled(idle && py); }
            testBtn.setVisible(a == null || py);
            testBtn.setEnabled(idle && py && !a.tests.isEmpty());
            browserBtn.setVisible(a != null && !py);
            if (a != null && a.submission != null && !"draft".equals(a.submission.status())) submitBtn.setText("Turn in again");
            else submitBtn.setText("Turn in");

            details.setText(a == null ? page("<p style='color:gray'>Pick a project above.</p>") : detailsHtml(a));
            details.setCaretPosition(0);
            testsPane.setText(a == null ? page("") : testsHtml(a, svc.lastReport()));
            testsPane.setCaretPosition(0);
            tabs.setTitleAt(1, a != null && !a.tests.isEmpty() ? "Tests (" + a.tests.size() + ")" : "Tests");
            renderChat();
            if (a != null && svc.takeChatRequest(a.id)) {
                tabs.setSelectedIndex(CHAT_TAB);
                SwingUtilities.invokeLater(chatInput::requestFocusInWindow);
            }

            if (err != null) { status.setForeground(JBColor.RED); status.setText(err); }
            else { status.setForeground(UIUtil.getContextHelpForeground()); status.setText(busy != null ? busy : "Connected to " + svc.serverUrl()); }
        } finally {
            updating = false;
        }
    }

    private String detailsHtml(Assignment a) {
        StringBuilder b = new StringBuilder();
        b.append("<h2>").append(esc(a.title)).append("</h2>");
        b.append("<p class='muted'>").append(esc(modeLabel(a.mode))).append(" · <b>").append(a.statusLabel()).append("</b>");
        if (a.reward > 0) b.append(" · ⭐ ").append(a.reward).append(" points for turning in");
        if (!a.dueDate.isEmpty()) b.append(" · 📅 due ").append(esc(a.dueDate));
        b.append("</p>");
        if (!a.isPython()) {
            b.append("<p>This is a <b>").append(esc(modeLabel(a.mode))).append("</b> project — it runs in AulaHack in the browser, not in PyCharm. ")
                    .append("<a href='browser'>Open it in the browser</a>.</p>");
        }
        if (a.submission != null && (a.submission.stars() > 0 || !a.submission.feedback().isEmpty())) {
            b.append("<div class='feedback'><b>Feedback from your teacher</b><br>")
                    .append("<span class='stars'>").append("★".repeat(a.submission.stars())).append("</span>")
                    .append("<span class='muted'>").append("★".repeat(Math.max(0, 3 - a.submission.stars()))).append("</span><br>")
                    .append(esc(a.submission.feedback().isEmpty() ? "Great work!" : a.submission.feedback()).replace("\n", "<br>"))
                    .append("</div>");
        }
        if (a.bugHunt) b.append("<div class='bug'><b>🐞 Bug hunt</b><br>This program has a bug. Run the tests, work out what goes wrong and fix it. ")
                .append("Change as little as you can: no need to rewrite it!</div>");
        b.append("<h3>Instructions</h3><p>")
                .append(a.description.isEmpty() ? "<span class='muted'>Have fun coding!</span>" : esc(a.description).replace("\n", "<br>"))
                .append("</p>");
        if (a.isPython()) {
            if (!a.tests.isEmpty()) {
                b.append("<p>🧪 ").append(a.tests.size()).append(" test").append(a.tests.size() > 1 ? "s" : "").append(" to pass");
                if (a.submission != null && a.submission.testsTotal() != null)
                    b.append(" — last run: <b>").append(a.submission.testsPassed()).append("/").append(a.submission.testsTotal()).append("</b> passed");
                b.append(".</p>");
            }
            b.append("<p class='muted'>Your file: <a href='file'>").append(esc(project.getBasePath() != null
                    ? relativize(svc.mainFile(a).toString(), project.getBasePath()) : svc.mainFile(a).toString())).append("</a>");
            b.append(" · <a href='reload'>reload from AulaHack</a></p>");
            b.append("<p class='muted'>Tip: <code>input()</code> works in the Run window — type your answer and press Enter. Your code is saved to AulaHack every minute while you work.</p>");
        }
        return page(b.toString());
    }

    private static String relativize(String path, String base) {
        return path.startsWith(base) ? path.substring(base.length()).replaceFirst("^[/\\\\]", "") : path;
    }

    private String testsHtml(Assignment a, SnapDojoService.TestReport report) {
        if (!a.isPython()) return page("");
        if (a.tests.isEmpty()) return page("<p class='muted'>This project has no tests.</p>");
        boolean have = report != null && report.assignmentId() == a.id;
        StringBuilder b = new StringBuilder();
        if (have) {
            long p = report.passed();
            int n = report.results().size();
            b.append("<h2 class='").append(p == n ? "pass" : "fail").append("'>")
                    .append(p == n ? "🎉 All " + n + " tests passed!" : p + " / " + n + " tests passed").append("</h2>");
        } else {
            b.append("<p>Press <b>Run tests</b> to check your program. Each test types its input lines into your <code>input()</code> calls ")
                    .append("and compares everything you <code>print</code> with the expected output ")
                    .append("(input prompts don't count; spaces at the end of a line are ignored).</p>");
        }
        for (int i = 0; i < a.tests.size(); i++) {
            Assignment.Test t = a.tests.get(i);
            SnapDojoService.TestResult r = have && i < report.results().size() ? report.results().get(i) : null;
            String mark = r == null ? "○" : switch (r.status()) { case PASS -> "✔"; case FAIL -> "✘"; case ERROR -> "⚠"; };
            String cls = r == null ? "muted" : r.status() == SnapDojoService.TestStatus.PASS ? "pass" : "fail";
            b.append("<div class='test'><b class='").append(cls).append("'>").append(mark).append(" Test ").append(i + 1).append("</b>")
                    .append(t.isPublic() ? "" : " <span class='muted'>🔒 hidden</span>");
            if (r != null && r.status() == SnapDojoService.TestStatus.ERROR) b.append(" <span class='fail'>— your program crashed</span>");
            if (t.isPublic()) b.append(block("Input", t.input().isEmpty() ? "(no input)" : t.input()));
            if (t.hasExpected()) b.append(block("Expected output", t.expected()));
            if (r != null) {
                b.append(block("Your output", r.run().output().isEmpty() ? "(nothing printed)" : r.run().output()));
                if (!r.run().errors().isBlank()) b.append(block("Errors", r.run().errors()));
                if (r.status() == SnapDojoService.TestStatus.FAIL && t.hasExpected()) b.append(firstDifference(r.run().output(), t.expected()));
            }
            b.append("</div>");
        }
        b.append(hintsHtml(svc.hints()));
        return page(b.toString());
    }

    private static final String[] HINT_LEVELS = {"Off", "Nudge", "Focus", "Explain"};

    /** The student's hints (oldest first) and the button for the next one, or why it's locked. */
    private String hintsHtml(JsonObject data) {
        if (data == null || !data.has("status")) return "";
        JsonObject st = data.getAsJsonObject("status");
        int max = Assignment.num(st, "max", 0);
        if (max == 0) return "";
        StringBuilder b = new StringBuilder("<h3>💡 Hints</h3>");
        if (data.has("hints")) for (JsonElement e : data.getAsJsonArray("hints")) {
            JsonObject h = e.getAsJsonObject();
            long id = h.get("id").getAsLong();
            int level = Math.max(1, Math.min(3, Assignment.num(h, "level", 1)));
            JsonElement hv = h.get("helpful");
            Boolean helpful = hv == null || hv.isJsonNull() ? null : hv.getAsBoolean();
            b.append("<div class='hintbox'><b>").append(HINT_LEVELS[level]).append("</b> <span class='muted'>")
                    .append(esc(Assignment.str(h, "concept"))).append("</span><br>")
                    .append(esc(Assignment.str(h, "hint")));
            String exp = Assignment.str(h, "experiment");
            if (!exp.isEmpty()) b.append("<br>🔬 <b>Try this:</b> ").append(esc(exp));
            b.append("<br><span class='muted'>Did this help? </span>")
                    .append("<a href='rate:").append(id).append(Boolean.TRUE.equals(helpful) ? ":clear'>👍 yes ✓</a>" : ":1'>👍 yes</a>")
                    .append(" · ")
                    .append("<a href='rate:").append(id).append(Boolean.FALSE.equals(helpful) ? ":clear'>👎 no ✓</a>" : ":0'>👎 no</a>")
                    .append("</div>");
        }
        boolean available = st.has("available") && st.get("available").getAsBoolean();
        if (available) b.append("<p><a href='hint'><b>💡 ").append(data.getAsJsonArray("hints").isEmpty() ? "Get a hint" : "Next hint").append("</b></a></p>");
        else b.append("<p class='muted'>").append(esc(Assignment.str(st, "reason"))).append("</p>");
        b.append("<p class='muted'>Hints never give you the answer. Your teacher allows up to <b>")
                .append(HINT_LEVELS[Math.min(3, max)].toLowerCase()).append("</b> hints and can see the ones you get.</p>");
        return b.toString();
    }

    private static String firstDifference(String got, String expected) {
        String[] g = SnapDojoService.normOut(got).split("\n", -1), e = SnapDojoService.normOut(expected).split("\n", -1);
        for (int i = 0; i < Math.max(g.length, e.length); i++) {
            String gi = i < g.length ? g[i] : null, ei = i < e.length ? e[i] : null;
            if (!Objects.equals(gi, ei)) {
                return "<p class='hint'>First difference on line " + (i + 1) + ": expected <code>" + esc(ei == null ? "(no more lines)" : ei)
                        + "</code>, got <code>" + esc(gi == null ? "(no more lines)" : gi) + "</code></p>";
            }
        }
        return "";
    }

    private static String block(String label, String text) {
        return "<div class='lbl'>" + label + "</div><pre>" + esc(text) + "</pre>";
    }

    private static String modeLabel(String mode) {
        return switch (mode) {
            case "python" -> "🐍 Python";
            case "terminal" -> "💻 Terminal (blocks)";
            case "logo" -> "🐢 Logo";
            default -> "🎮 Game (Snap!)";
        };
    }

    // ---------- chat ----------
    private JComponent buildChat() {
        chatInput.setLineWrap(true);
        chatInput.setWrapStyleWord(true);
        chatInput.getEmptyText().setText("What are you stuck on?");
        chatInput.setToolTipText("Enter sends, Shift+Enter starts a new line");
        chatInput.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0), "send");
        chatInput.getInputMap().put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, InputEvent.SHIFT_DOWN_MASK), "insert-break");
        chatInput.getActionMap().put("send", new AbstractAction() {
            @Override public void actionPerformed(ActionEvent e) { sendChat(); }
        });
        sendBtn.addActionListener(e -> sendChat());
        chatError.setForeground(JBColor.RED);
        chatError.setAllowAutoWrapping(true);
        JPanel row = new JPanel(new BorderLayout(JBUI.scale(4), 0));
        row.add(new JBScrollPane(chatInput), BorderLayout.CENTER);
        row.add(sendBtn, BorderLayout.EAST);
        JPanel form = new JPanel(new BorderLayout());
        form.setBorder(JBUI.Borders.empty(4, 8));
        form.add(chatError, BorderLayout.NORTH);
        form.add(row, BorderLayout.CENTER);
        JPanel panel = new JPanel(new BorderLayout());
        panel.add(new JBScrollPane(chatPane), BorderLayout.CENTER);
        panel.add(form, BorderLayout.SOUTH);
        return panel;
    }

    /** Every few seconds: the selected project's thread, and now and then the unread counts of the class. */
    private void pollChat() {
        if (!svc.isLoggedIn()) return;
        Assignment a = svc.selected();
        if (a != null) svc.refreshChat(a.id, chatPane.isShowing());
        if (++ticks % 4 == 0) svc.refreshUnread();
    }

    private void sendChat() {
        Assignment a = svc.selected();
        String text = chatInput.getText().trim();
        if (a == null || text.isEmpty() || sending) return;
        if (text.length() > MAX_MESSAGE) { chatError.setText("Messages can be up to " + MAX_MESSAGE + " characters."); return; }
        long aid = a.id;
        sending = true;
        sendBtn.setEnabled(false);
        chatError.setText("");
        svc.sendMessage(aid, text, failure -> {
            sending = false;
            sendBtn.setEnabled(svc.selected() != null);
            if (failure != null) { chatError.setText(failure); return; } // the text stays, to try again
            if (chatShown == aid) { if (chatInput.getText().trim().equals(text)) chatInput.setText(""); }
            else drafts.remove(aid);
        });
    }

    private void renderChat() {
        Assignment a = svc.selected();
        long aid = a == null ? -1 : a.id;
        if (aid != chatShown) { // never carry a half-written message over to another project
            if (chatShown >= 0) drafts.put(chatShown, chatInput.getText());
            chatShown = aid;
            chatInput.setText(drafts.getOrDefault(aid, ""));
            chatError.setText("");
            if (aid >= 0) SwingUtilities.invokeLater(this::pollChat);
        }
        chatInput.setEnabled(a != null);
        sendBtn.setEnabled(a != null && !sending);
        int unread = a == null ? 0 : svc.unread(aid);
        tabs.setTitleAt(CHAT_TAB, unread > 0 ? "Chat (" + unread + ")" : "Chat");
        projectList.repaint();
        String body = chatBody(a, svc.chat());
        if (body.equals(chatHtml)) return; // keeps the scroll position and any selected text
        chatHtml = body;
        chatPane.setText(page(body));
        SwingUtilities.invokeLater(() -> chatPane.setCaretPosition(chatPane.getDocument().getLength()));
    }

    private static String chatBody(Assignment a, SnapDojoService.Chat chat) {
        if (a == null) return "<p class='muted'>Pick a project above.</p>";
        if (chat == null || chat.assignmentId() != a.id) return "<p class='muted'>Loading messages…</p>";
        if (chat.messages().isEmpty()) return "<p class='muted'>No messages yet. Ask your teacher about this project.</p>";
        StringBuilder b = new StringBuilder();
        for (JsonObject m : chat.messages()) {
            boolean mine = m.get("mine").getAsBoolean();
            b.append("<div class='").append(mine ? "test" : "hintbox").append("'><span class='muted'>")
                    .append(mine ? "You" : esc(Assignment.str(m, "sender"))).append(" · ")
                    .append(esc(DateFormatUtil.formatPrettyDateTime(m.get("created_at").getAsLong() * 1000)))
                    .append("</span><br>").append(esc(Assignment.str(m, "text")).replace("\n", "<br>")).append("</div>");
        }
        return b.toString();
    }

    // ---------- html helpers ----------
    private JEditorPane html() {
        JEditorPane p = new JEditorPane();
        p.setEditorKit(HTMLEditorKitBuilder.simple());
        p.setEditable(false);
        p.setBorder(JBUI.Borders.empty(8));
        p.addHyperlinkListener(e -> {
            if (e.getEventType() != HyperlinkEvent.EventType.ACTIVATED) return;
            Assignment a = svc.selected();
            if (a == null) return;
            switch (e.getDescription()) {
                case "file" -> svc.open(a);
                case "reload" -> svc.reloadFromServer(a);
                case "browser" -> BrowserUtil.browse(svc.serverUrl() + "/#/work/" + a.id);
                case "hint" -> svc.askHint(a);
                default -> {
                    String d = e.getDescription();
                    if (d.startsWith("rate:")) { // rate:<id>:<1|0|clear>
                        String[] parts = d.split(":");
                        svc.rateHint(a, Long.parseLong(parts[1]), "clear".equals(parts[2]) ? null : "1".equals(parts[2]));
                    } else if (e.getURL() != null) BrowserUtil.browse(e.getURL());
                }
            }
        });
        return p;
    }

    private static String page(String body) {
        String fg = ColorUtil.toHtmlColor(UIUtil.getLabelForeground());
        String muted = ColorUtil.toHtmlColor(UIUtil.getContextHelpForeground());
        String pre = ColorUtil.toHtmlColor(JBColor.namedColor("EditorPane.inactiveBackground", new JBColor(0xf3f4f6, 0x2b2d30)));
        String green = ColorUtil.toHtmlColor(new JBColor(0x1a7f37, 0x57ab5a));
        String red = ColorUtil.toHtmlColor(new JBColor(0xcf222e, 0xe5534b));
        String gold = ColorUtil.toHtmlColor(new JBColor(0xd4a017, 0xf5c542));
        String fbBg = ColorUtil.toHtmlColor(new JBColor(0xeffbf6, 0x23332b));
        return "<html><head><style>"
                + "body{color:" + fg + ";font-family:sans-serif;margin:0}"
                + "h2{margin:0 0 4px 0;font-size:1.25em} h3{margin:10px 0 2px 0}"
                + ".muted{color:" + muted + "} .pass{color:" + green + "} .fail{color:" + red + "}"
                + ".stars{color:" + gold + ";font-size:1.3em}"
                + ".feedback{background:" + fbBg + ";padding:6px;margin:6px 0}"
                + "pre{background:" + pre + ";padding:4px 6px;margin:2px 0 6px 0;font-family:monospace}"
                + "code{font-family:monospace} .lbl{color:" + muted + ";font-size:0.9em;margin-top:4px}"
                + ".test{margin:4px 0 10px 0} .hint{margin:2px 0}"
                + ".hintbox{background:" + fbBg + ";padding:6px;margin:4px 0 8px 0}"
                + ".bug{background:" + ColorUtil.toHtmlColor(new JBColor(0xfff4e8, 0x3a2e24)) + ";padding:6px;margin:6px 0}"
                + "</style></head><body>" + body + "</body></html>";
    }

    private static String esc(String s) {
        return s == null ? "" : s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    private static JComponent centered(JComponent c) {
        JPanel p = new JPanel(new GridBagLayout());
        p.add(c);
        return p;
    }

    static final class IconLoaderHolder {
        static final Icon LOGO = com.intellij.openapi.util.IconLoader.getIcon("/icons/snapdojo.svg", SnapDojoPanel.class);
    }
}
