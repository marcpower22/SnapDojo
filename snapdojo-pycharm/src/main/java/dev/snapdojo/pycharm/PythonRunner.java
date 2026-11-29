package dev.snapdojo.pycharm;

import com.intellij.execution.RunContentExecutor;
import com.intellij.execution.configurations.GeneralCommandLine;
import com.intellij.execution.process.CapturingProcessHandler;
import com.intellij.execution.process.KillableColoredProcessHandler;
import com.intellij.execution.process.ProcessOutput;
import com.intellij.execution.ExecutionException;
import com.intellij.openapi.application.PathManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.projectRoots.Sdk;
import com.intellij.openapi.roots.ProjectRootManager;
import com.intellij.openapi.util.SystemInfo;
import org.jetbrains.annotations.Nullable;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

/** Finds a Python interpreter and runs student programs (interactively, or fed with test input). */
public final class PythonRunner {
    private PythonRunner() {}

    /** Settings override → the project's Python interpreter (PyCharm) → python3/python on PATH. */
    public static @Nullable String findPython(Project project) {
        String custom = SnapDojoSettings.get().getState().pythonPath;
        if (custom != null && !custom.isBlank() && new File(custom.trim()).canExecute()) return custom.trim();
        Sdk sdk = ProjectRootManager.getInstance(project).getProjectSdk();
        if (sdk != null && sdk.getHomePath() != null && sdk.getSdkType().getName().toLowerCase().contains("python")) {
            if (new File(sdk.getHomePath()).canExecute()) return sdk.getHomePath();
        }
        String[] names = SystemInfo.isWindows ? new String[]{"python.exe", "py.exe", "python3.exe"} : new String[]{"python3", "python"};
        String path = System.getenv("PATH");
        if (path == null) return null;
        for (String n : names) {
            for (String dir : path.split(File.pathSeparator)) {
                if (dir.isEmpty()) continue;
                File f = new File(dir, n);
                // skip the Windows Store "python.exe" stub that only opens the Store
                if (f.isFile() && f.canExecute() && !f.getPath().contains("WindowsApps")) return f.getAbsolutePath();
            }
        }
        return null;
    }

    private static GeneralCommandLine base(String python, Path dir) {
        return new GeneralCommandLine(python)
                .withWorkDirectory(dir.toFile())
                .withCharset(StandardCharsets.UTF_8)
                .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE)
                .withEnvironment("PYTHONIOENCODING", "utf-8")
                .withEnvironment("PYTHONUNBUFFERED", "1");
    }

    /** Runs the program in the Run tool window; the console accepts typed input for input(). Call on the UI thread. */
    public static void runInConsole(Project project, String python, Path file, String title, Runnable rerun) throws ExecutionException {
        GeneralCommandLine cmd = base(python, file.getParent()).withParameters("-u", file.getFileName().toString());
        KillableColoredProcessHandler handler = new KillableColoredProcessHandler(cmd);
        new RunContentExecutor(project, handler)
                .withTitle("AulaHack: " + title)
                .withRerun(rerun)
                .withActivateToolWindow(true)
                .withFocusToolWindow(true)
                .run();
    }

    public record TestRun(String output, String errors, boolean error, boolean timedOut) {}

    /** Runs the program once with the given stdin; prompts of input() are not part of the output. Blocking. */
    public static TestRun runWithInput(String python, Path file, String input, int timeoutSeconds) throws ExecutionException, IOException {
        GeneralCommandLine cmd = base(python, file.getParent())
                .withParameters("-u", runnerScript().toString(), file.toAbsolutePath().toString());
        CapturingProcessHandler handler = new CapturingProcessHandler(cmd);
        String in = input == null ? "" : input.replace("\r\n", "\n");
        if (!in.isEmpty() && !in.endsWith("\n")) in += "\n";
        try (OutputStream os = handler.getProcessInput()) {
            if (os != null) os.write(in.getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
            // the program may exit before reading all of its input
        }
        ProcessOutput out = handler.runProcess(timeoutSeconds * 1000, true);
        boolean timedOut = out.isTimeout();
        String err = out.getStderr();
        if (timedOut) err = (err.isEmpty() ? "" : err + "\n") + "⏱ Stopped after " + timeoutSeconds + " s — is there an infinite loop, or an input() the test doesn't answer?";
        return new TestRun(out.getStdout(), err, timedOut || out.getExitCode() != 0, timedOut);
    }

    private static Path runner;

    private static synchronized Path runnerScript() throws IOException {
        if (runner != null && Files.exists(runner)) return runner;
        Path dir = Paths.get(PathManager.getSystemPath(), "snapdojo");
        Files.createDirectories(dir);
        Path p = dir.resolve("snapdojo_test_runner.py");
        try (InputStream is = PythonRunner.class.getResourceAsStream("/snapdojo/test_runner.py")) {
            if (is == null) throw new IOException("test runner script missing from the plugin");
            Files.write(p, is.readAllBytes());
        }
        return runner = p;
    }
}
