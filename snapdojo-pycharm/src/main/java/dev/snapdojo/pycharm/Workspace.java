package dev.snapdojo.pycharm;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import org.jetbrains.annotations.Nullable;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.text.Normalizer;
import java.util.Locale;

/**
 * Where SnapDojo projects live on disk:
 * {@code <project>/snapdojo/<class>/<title>-<id>/main.py}, next to a {@code .snapdojo.json} marker
 * that links the folder back to the assignment on the server.
 */
public final class Workspace {
    public static final String MAIN_FILE = "main.py";
    public static final String META_FILE = ".snapdojo.json";

    private Workspace() {}

    public static Path root(Project project) {
        String base = project.getBasePath();
        return (base != null ? Paths.get(base) : Paths.get(System.getProperty("user.home"), "SnapDojo")).resolve("snapdojo");
    }

    public static Path folderFor(Project project, Assignment a) {
        return root(project).resolve(slug(a.className, "class")).resolve(slug(a.title, "project") + "-" + a.id);
    }

    public static Path mainFile(Project project, Assignment a) { return folderFor(project, a).resolve(MAIN_FILE); }

    public static void writeMeta(Path folder, Assignment a, String server) throws IOException {
        JsonObject o = new JsonObject();
        o.addProperty("server", server);
        o.addProperty("assignmentId", a.id);
        o.addProperty("classId", a.classId);
        o.addProperty("title", a.title);
        o.addProperty("file", MAIN_FILE);
        Files.createDirectories(folder);
        Files.writeString(folder.resolve(META_FILE),
                "// SnapDojo project link (used by the PyCharm plugin). Don't edit.\n" + o + "\n", StandardCharsets.UTF_8);
    }

    /** The assignment id a file belongs to (by looking for the marker in its folder or a parent), or -1. */
    public static long assignmentIdFor(@Nullable VirtualFile file) {
        JsonObject meta = metaFor(file);
        try { return meta == null ? -1 : meta.get("assignmentId").getAsLong(); } catch (RuntimeException e) { return -1; }
    }

    /** The server a file's project was downloaded from, or null. */
    static @Nullable String serverFor(@Nullable VirtualFile file) {
        JsonObject meta = metaFor(file);
        try { return meta == null ? null : meta.get("server").getAsString(); } catch (RuntimeException e) { return null; }
    }

    private static @Nullable JsonObject metaFor(@Nullable VirtualFile file) {
        for (VirtualFile dir = file == null ? null : (file.isDirectory() ? file : file.getParent()); dir != null; dir = dir.getParent()) {
            VirtualFile meta = dir.findChild(META_FILE);
            if (meta != null) {
                try {
                    String text = new String(meta.contentsToByteArray(), StandardCharsets.UTF_8);
                    return JsonParser.parseString(text.substring(text.indexOf('{'))).getAsJsonObject();
                } catch (Exception e) {
                    return null;
                }
            }
        }
        return null;
    }

    static String slug(String s, String fallback) {
        String n = Normalizer.normalize(s == null ? "" : s, Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        n = n.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "_").replaceAll("^_+|_+$", "");
        if (n.length() > 40) n = n.substring(0, 40).replaceAll("_+$", "");
        return n.isEmpty() ? fallback : n;
    }
}
