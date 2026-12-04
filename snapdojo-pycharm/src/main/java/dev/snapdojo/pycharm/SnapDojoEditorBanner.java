package dev.snapdojo.pycharm;

import com.intellij.openapi.fileEditor.FileEditor;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.ui.EditorNotificationPanel;
import com.intellij.ui.EditorNotificationProvider;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import javax.swing.*;
import java.util.function.Function;

/** A banner above a SnapDojo project's main.py: title + Run / Run tests / Save / Turn in. */
public final class SnapDojoEditorBanner implements EditorNotificationProvider {
    @Override
    public @Nullable Function<? super @NotNull FileEditor, ? extends @Nullable JComponent> collectNotificationData(@NotNull Project project, @NotNull VirtualFile file) {
        if (!"py".equalsIgnoreCase(file.getExtension())) return null;
        long aid = Workspace.assignmentIdFor(file);
        if (aid < 0) return null;
        return editor -> {
            SnapDojoService svc = SnapDojoService.get(project);
            Assignment a = svc.known(aid);
            EditorNotificationPanel p = new EditorNotificationPanel(editor, EditorNotificationPanel.Status.Info);
            if (svc.isLoggedIn() && a == null) {
                p.setText("AulaHack project");
                p.createActionLabel("Load from AulaHack", () -> svc.selectAssignment(aid));
                return p;
            }
            if (!svc.isLoggedIn()) {
                p.setText("AulaHack project — log in from the AulaHack tool window to run tests and turn it in.");
                p.createActionLabel("Open AulaHack", () -> {
                    var tw = com.intellij.openapi.wm.ToolWindowManager.getInstance(project).getToolWindow("SnapDojo");
                    if (tw != null) tw.show();
                    svc.init();
                });
                return p;
            }
            p.setText("🧩 AulaHack · " + a.title + " · " + a.statusLabel()
                    + (a.submission != null && a.submission.testsTotal() != null ? " · 🧪 " + a.submission.testsPassed() + "/" + a.submission.testsTotal() : ""));
            p.createActionLabel("▶ Run", () -> svc.run(a));
            if (!a.tests.isEmpty()) p.createActionLabel("🧪 Run tests", () -> {
                var tw = com.intellij.openapi.wm.ToolWindowManager.getInstance(project).getToolWindow("SnapDojo");
                if (tw != null) tw.show();
                svc.runTests(a);
            });
            p.createActionLabel("💾 Save", () -> svc.save(a, false));
            p.createActionLabel("📬 Turn in", () -> svc.save(a, true));
            int unread = svc.unread(a.id);
            p.createActionLabel(unread > 0 ? "💬 Chat (" + unread + " new)" : "💬 Ask teacher", () -> svc.openChat(a.id));
            return p;
        };
    }
}
