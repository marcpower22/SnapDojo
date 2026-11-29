package dev.snapdojo.pycharm;

import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.CommonDataKeys;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.wm.ToolWindowManager;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

/** Tools → SnapDojo and editor right-click actions, acting on the SnapDojo project of the current file. */
public final class SnapDojoActions {
    private SnapDojoActions() {}

    /** The assignment for the file in the editor (if it lives in a SnapDojo folder), else the one selected in the panel. */
    static @Nullable Assignment target(AnActionEvent e) {
        Project project = e.getProject();
        if (project == null) return null;
        SnapDojoService svc = SnapDojoService.get(project);
        if (!svc.isLoggedIn()) return null;
        VirtualFile file = e.getData(CommonDataKeys.VIRTUAL_FILE);
        long aid = Workspace.assignmentIdFor(file);
        if (aid >= 0) {
            Assignment a = svc.known(aid);
            if (a != null) return a;
            Assignment sel = svc.selected();
            return sel != null && sel.id == aid ? sel : null;
        }
        Assignment sel = svc.selected();
        return sel != null && sel.isPython() ? sel : null;
    }

    abstract static class Base extends DumbAwareAction {
        @Override public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.BGT; }

        @Override public void update(@NotNull AnActionEvent e) {
            Assignment a = target(e);
            e.getPresentation().setEnabled(a != null && a.isPython());
        }

        @Override public void actionPerformed(@NotNull AnActionEvent e) {
            Project project = e.getProject();
            Assignment a = target(e);
            if (project == null || a == null) return;
            perform(project, SnapDojoService.get(project), a);
        }

        abstract void perform(Project project, SnapDojoService svc, Assignment a);
    }

    public static final class Run extends Base {
        @Override void perform(Project p, SnapDojoService svc, Assignment a) { svc.run(a); }
    }

    public static final class Test extends Base {
        @Override public void update(@NotNull AnActionEvent e) {
            Assignment a = target(e);
            e.getPresentation().setEnabled(a != null && a.isPython() && !a.tests.isEmpty());
        }

        @Override void perform(Project p, SnapDojoService svc, Assignment a) {
            var tw = ToolWindowManager.getInstance(p).getToolWindow("SnapDojo");
            if (tw != null) tw.show();
            svc.runTests(a);
        }
    }

    public static final class Save extends Base {
        @Override void perform(Project p, SnapDojoService svc, Assignment a) { svc.save(a, false); }
    }

    public static final class TurnIn extends Base {
        @Override void perform(Project p, SnapDojoService svc, Assignment a) { svc.save(a, true); }
    }
}
