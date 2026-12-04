package dev.snapdojo.pycharm;

import org.jetbrains.annotations.Nullable;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;
import java.util.List;

/**
 * Keeps {@code main.py} and the copy on SnapDojo from overwriting each other. Each project folder remembers who last
 * synced it and a hash of that code, which tells which side changed since.
 */
final class LocalSync {
    static final String STATE_FILE = ".snapdojo.sync";

    enum Action { IN_SYNC, PULL, PUSH, CONFLICT }

    /** owner: "server#userId"; hash: of the code both sides had at the last sync. */
    record State(String owner, String hash) {}

    private LocalSync() {}

    /**
     * @param state         the last sync, or null if unknown (folder made by an older plugin)
     * @param hasSubmission false while the server only has the starter, not work of this student
     */
    static Action decide(String local, String server, @Nullable State state, String owner, boolean hasSubmission) {
        if (normalize(local).equals(normalize(server))) return Action.IN_SYNC;
        // someone else's folder (shared computer): never move code in either direction without asking
        if (state != null && !state.owner().equals(owner)) return Action.CONFLICT;
        if (state != null && state.hash().equals(hash(local))) return Action.PULL;
        if (state != null && state.hash().equals(hash(server))) return Action.PUSH;
        return hasSubmission ? Action.CONFLICT : Action.PUSH;
    }

    static String normalize(String code) { return code.replace("\r\n", "\n").replace('\r', '\n'); }

    static String hash(String code) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(normalize(code).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static @Nullable State read(Path folder) throws IOException {
        Path f = folder.resolve(STATE_FILE);
        if (!Files.exists(f)) return null;
        List<String> lines = Files.readAllLines(f, StandardCharsets.UTF_8);
        return lines.size() < 2 ? null : new State(lines.get(0), lines.get(1));
    }

    static void write(Path folder, String owner, String code) throws IOException {
        Files.writeString(folder.resolve(STATE_FILE), owner + "\n" + hash(code) + "\n", StandardCharsets.UTF_8);
    }

    /** Keeps a copy of code that is about to be replaced; returns the new file. */
    static Path backup(Path folder, String code) throws IOException {
        String stamp = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss-SSS"));
        Path f = folder.resolve("backup-" + stamp + ".py");
        Files.writeString(f, code, StandardCharsets.UTF_8);
        return f;
    }
}
