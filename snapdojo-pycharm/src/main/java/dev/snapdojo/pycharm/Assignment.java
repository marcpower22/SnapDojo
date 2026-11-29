package dev.snapdojo.pycharm;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.util.ArrayList;
import java.util.List;

/** A SnapDojo project ("assignment") as the student sees it. */
public final class Assignment {
    public record Test(int id, String input, String expected, boolean isPublic) {
        /** Students never receive the expected output of hidden tests. */
        public boolean hasExpected() { return expected != null; }
    }

    public record Submission(String status, int stars, String feedback, Integer testsPassed, Integer testsTotal) {}

    public final long id;
    public final long classId;
    public final String className;
    public final String title;
    public final String description;
    public final String mode;
    public final int reward;
    public final String dueDate;
    public final List<Test> tests;
    /** The starter has a planted bug to find and fix (the server picks which one). */
    public final boolean bugHunt;
    public final Submission submission;

    private Assignment(JsonObject root) {
        JsonObject a = root.getAsJsonObject("assignment");
        JsonObject c = root.getAsJsonObject("class");
        id = a.get("id").getAsLong();
        classId = c.get("id").getAsLong();
        className = str(c, "name");
        title = str(a, "title");
        description = str(a, "description");
        mode = a.has("mode") && !a.get("mode").isJsonNull() ? a.get("mode").getAsString() : "game";
        reward = num(a, "reward", 0);
        dueDate = str(a, "due_date");
        List<Test> t = new ArrayList<>();
        if (a.has("tests") && a.get("tests").isJsonArray()) {
            for (JsonElement e : a.getAsJsonArray("tests")) {
                JsonObject o = e.getAsJsonObject();
                t.add(new Test(num(o, "id", t.size()), str(o, "input"),
                        o.has("expected") && !o.get("expected").isJsonNull() ? o.get("expected").getAsString() : null,
                        o.has("public") && o.get("public").getAsBoolean()));
            }
        }
        tests = List.copyOf(t);
        bugHunt = a.has("bug_hunt") && !a.get("bug_hunt").isJsonNull() && a.get("bug_hunt").getAsBoolean();
        JsonElement s = root.get("submission");
        if (s != null && s.isJsonObject()) {
            JsonObject so = s.getAsJsonObject();
            submission = new Submission(str(so, "status"), num(so, "stars", 0), str(so, "feedback"),
                    nullableInt(so, "tests_passed"), nullableInt(so, "tests_total"));
        } else {
            submission = null;
        }
    }

    public static Assignment fromJson(JsonObject root) { return new Assignment(root); }

    public boolean isPython() { return "python".equals(mode); }

    public String statusLabel() {
        if (submission == null) return "To do";
        return switch (submission.status()) {
            case "submitted" -> "Turned in";
            case "reviewed" -> "Reviewed";
            default -> "In progress";
        };
    }

    static String str(JsonObject o, String k) {
        JsonElement e = o.get(k);
        return e == null || e.isJsonNull() ? "" : e.getAsString();
    }

    static int num(JsonObject o, String k, int def) {
        JsonElement e = o.get(k);
        try { return e == null || e.isJsonNull() ? def : e.getAsInt(); } catch (RuntimeException ex) { return def; }
    }

    private static Integer nullableInt(JsonObject o, String k) {
        JsonElement e = o.get(k);
        return e == null || e.isJsonNull() ? null : e.getAsInt();
    }
}
