package dev.snapdojo.pycharm;

import com.intellij.credentialStore.CredentialAttributes;
import com.intellij.credentialStore.CredentialAttributesKt;
import com.intellij.credentialStore.Credentials;
import com.intellij.ide.passwordSafe.PasswordSafe;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.components.PersistentStateComponent;
import com.intellij.openapi.components.State;
import com.intellij.openapi.components.Storage;
import org.jetbrains.annotations.NotNull;

/** IDE-wide settings. The session token lives in the IDE password safe, never in this file. */
@State(name = "SnapDojoSettings", storages = @Storage("snapdojo.xml"))
public final class SnapDojoSettings implements PersistentStateComponent<SnapDojoSettings.S> {
    public static final class S {
        public String serverUrl = "http://localhost:3000";
        public String userName = "";
        /** Optional: path to a python executable (otherwise the project interpreter, then python3 on PATH). */
        public String pythonPath = "";
        /** Seconds a single test may run before it is stopped (infinite loops). */
        public int testTimeoutSeconds = 10;
    }

    private S state = new S();

    public static SnapDojoSettings get() { return ApplicationManager.getApplication().getService(SnapDojoSettings.class); }

    @Override public @NotNull S getState() { return state; }
    @Override public void loadState(@NotNull S s) { state = s; }

    private static CredentialAttributes attrs(String server) {
        return new CredentialAttributes(CredentialAttributesKt.generateServiceName("SnapDojo", SnapDojoClient.normalize(server)));
    }

    /** Blocking (the password safe may hit the OS keychain): call off the UI thread. */
    public String loadToken() {
        Credentials c = PasswordSafe.getInstance().get(attrs(state.serverUrl));
        return c == null ? null : c.getPasswordAsString();
    }

    public void storeToken(String token) {
        PasswordSafe.getInstance().set(attrs(state.serverUrl), token == null ? null : new Credentials("student", token));
    }
}
