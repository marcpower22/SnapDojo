package dev.snapdojo.pycharm;

import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory;
import com.intellij.openapi.options.Configurable;
import com.intellij.openapi.ui.TextFieldWithBrowseButton;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.components.JBTextField;
import com.intellij.util.ui.FormBuilder;
import com.intellij.util.ui.UIUtil;
import org.jetbrains.annotations.Nls;

import javax.swing.*;

/** Settings → Tools → SnapDojo. */
public final class SnapDojoConfigurable implements Configurable {
    private TextFieldWithBrowseButton python;
    private JBTextField timeout;

    @Override public @Nls String getDisplayName() { return "AulaHack"; }

    @Override public JComponent createComponent() {
        python = new TextFieldWithBrowseButton();
        python.addBrowseFolderListener(null, FileChooserDescriptorFactory.createSingleFileNoJarsDescriptor().withTitle("Python Interpreter"));
        timeout = new JBTextField();
        JBLabel hint = new JBLabel("Leave empty to use the project's Python interpreter, or python3 from the PATH.");
        hint.setForeground(UIUtil.getContextHelpForeground());
        return FormBuilder.createFormBuilder()
                .addLabeledComponent("Python executable:", python)
                .addComponentToRightColumn(hint)
                .addLabeledComponent("Test time limit (seconds):", timeout)
                .addComponentFillVertically(new JPanel(), 0)
                .getPanel();
    }

    private int timeoutValue() {
        try { return Math.max(1, Math.min(300, Integer.parseInt(timeout.getText().trim()))); } catch (NumberFormatException e) { return 10; }
    }

    @Override public boolean isModified() {
        SnapDojoSettings.S s = SnapDojoSettings.get().getState();
        return !python.getText().trim().equals(s.pythonPath) || timeoutValue() != s.testTimeoutSeconds;
    }

    @Override public void apply() {
        SnapDojoSettings.S s = SnapDojoSettings.get().getState();
        s.pythonPath = python.getText().trim();
        s.testTimeoutSeconds = timeoutValue();
    }

    @Override public void reset() {
        SnapDojoSettings.S s = SnapDojoSettings.get().getState();
        python.setText(s.pythonPath);
        timeout.setText(String.valueOf(s.testTimeoutSeconds));
    }
}
