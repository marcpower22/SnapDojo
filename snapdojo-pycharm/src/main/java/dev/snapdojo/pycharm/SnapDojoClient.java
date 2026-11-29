package dev.snapdojo.pycharm;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;

/** Tiny client for the SnapDojo REST API (same endpoints the web app uses, with a Bearer token). */
public final class SnapDojoClient {
    public static final class ApiException extends IOException {
        public final int status;
        ApiException(int status, String message) { super(message); this.status = status; }
        public boolean isUnauthorized() { return status == 401; }
    }

    private static final Gson GSON = new Gson();
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();
    private final String baseUrl;
    private volatile String token;

    public SnapDojoClient(String baseUrl, String token) {
        this.baseUrl = normalize(baseUrl);
        this.token = token;
    }

    public static String normalize(String url) {
        String u = url == null ? "" : url.trim();
        if (u.isEmpty()) u = "http://localhost:3000";
        if (!u.matches("(?i)^https?://.*")) u = "http://" + u;
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        return u;
    }

    public String baseUrl() { return baseUrl; }
    public String token() { return token; }

    // ---------- endpoints ----------

    /** Logs a student in with their 6-letter code; returns {user, token}. */
    public JsonObject loginStudent(String code) throws IOException {
        JsonObject body = new JsonObject();
        body.addProperty("code", code);
        body.addProperty("wantToken", true);
        JsonObject r = call("POST", "/api/auth/student", body);
        if (!r.has("token")) throw new ApiException(500, "This SnapDojo server is too old for the PyCharm plugin (no token in login reply)");
        token = r.get("token").getAsString();
        return r;
    }

    public JsonObject me() throws IOException { return call("GET", "/api/me", null); }

    public JsonArray classes() throws IOException { return call("GET", "/api/classes", null).getAsJsonArray("classes"); }

    public JsonObject classDetail(long classId) throws IOException { return call("GET", "/api/classes/" + classId, null); }

    public JsonObject assignment(long aid) throws IOException { return call("GET", "/api/assignments/" + aid, null); }

    /** The code the student should start from: their saved work, else the teacher's starter (may be null). */
    public String project(long aid) throws IOException {
        JsonElement xml = call("GET", "/api/assignments/" + aid + "/project", null).get("xml");
        return xml == null || xml.isJsonNull() ? null : xml.getAsString();
    }

    public JsonObject saveSubmission(long aid, String code, String thumbnail, boolean submit) throws IOException {
        JsonObject body = new JsonObject();
        body.addProperty("xml", code);
        if (thumbnail != null) body.addProperty("thumbnail", thumbnail);
        body.addProperty("submit", submit);
        return call("PUT", "/api/assignments/" + aid + "/submission", body);
    }

    public record TestOutput(int id, String output, boolean error) {}

    /** Sends program outputs; the server judges them (hidden expected outputs never leave it). */
    public JsonArray check(long aid, List<TestOutput> outputs) throws IOException {
        JsonObject body = new JsonObject();
        JsonArray arr = new JsonArray();
        for (TestOutput o : outputs) {
            JsonObject r = new JsonObject();
            r.addProperty("id", o.id());
            r.addProperty("output", o.output());
            r.addProperty("error", o.error());
            arr.add(r);
        }
        body.add("results", arr);
        return call("POST", "/api/assignments/" + aid + "/check", body).getAsJsonArray("results");
    }

    /** The student's hints for a project and whether the next one is unlocked: {hints:[…], status:{available, level, max, reason}}. */
    public JsonObject hints(long aid) throws IOException { return call("GET", "/api/assignments/" + aid + "/hints", null); }

    /** Asks the server for the next hint (it decides the level and whether one is unlocked). */
    public JsonObject requestHint(long aid) throws IOException { return call("POST", "/api/assignments/" + aid + "/hint", new JsonObject()); }

    /** helpful: true / false, or null to clear the rating. */
    public void rateHint(long hintId, Boolean helpful) throws IOException {
        JsonObject body = new JsonObject();
        if (helpful == null) body.add("helpful", com.google.gson.JsonNull.INSTANCE); else body.addProperty("helpful", helpful);
        call("POST", "/api/hints/" + hintId + "/rate", body);
    }

    /** The project's thread with the teacher: {unread, messages:[{id, mine, sender, text, created_at}]}. read marks it as seen. */
    public JsonObject messages(long aid, boolean read) throws IOException {
        return call("GET", "/api/assignments/" + aid + "/messages?read=" + (read ? 1 : 0), null);
    }

    public void sendMessage(long aid, String text) throws IOException {
        JsonObject body = new JsonObject();
        body.addProperty("text", text);
        call("POST", "/api/assignments/" + aid + "/messages", body);
    }

    /** Polled while a project is open: a non-null id means the teacher asked for the latest version (🔄 Sync). */
    public boolean saveRequested(long aid) throws IOException {
        JsonElement r = call("GET", "/api/assignments/" + aid + "/sync", null).get("save_request");
        return r != null && !r.isJsonNull();
    }

    // ---------- plumbing ----------

    private JsonObject call(String method, String path, JsonObject body) throws IOException {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(baseUrl + path))
                .timeout(Duration.ofSeconds(30))
                .header("Accept", "application/json");
        if (token != null && !token.isEmpty()) b.header("Authorization", "Bearer " + token);
        if (body != null) {
            b.header("Content-Type", "application/json");
            b.method(method, HttpRequest.BodyPublishers.ofString(GSON.toJson(body), StandardCharsets.UTF_8));
        } else {
            b.method(method, HttpRequest.BodyPublishers.noBody());
        }
        HttpResponse<String> res;
        try {
            res = http.send(b.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("Request interrupted", e);
        } catch (IOException e) {
            throw new IOException("Can't reach the SnapDojo server at " + baseUrl + " (" + e.getClass().getSimpleName()
                    + (e.getMessage() != null ? ": " + e.getMessage() : "") + ")", e);
        }
        JsonObject json;
        try {
            JsonElement el = JsonParser.parseString(res.body());
            json = el.isJsonObject() ? el.getAsJsonObject() : new JsonObject();
        } catch (RuntimeException e) {
            json = new JsonObject();
        }
        if (res.statusCode() >= 400) {
            String msg = json.has("error") ? json.get("error").getAsString() : "Request failed (" + res.statusCode() + ")";
            throw new ApiException(res.statusCode(), msg);
        }
        return json;
    }
}
