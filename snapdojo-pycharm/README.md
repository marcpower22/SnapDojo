# AulaHack for PyCharm

A JetBrains plugin that connects PyCharm (or any IntelliJ-based IDE, 2026.3+) to a
[AulaHack](../snapdojo) classroom so students can do **🐍 Python mode** terminal projects in a real IDE.

## What students can do

Open the **AulaHack** tool window (right sidebar), enter the classroom server URL and their
6-letter login code, then:

- pick a class (their points are shown) and a project; read the instructions and teacher feedback;
- **Open** the project. It becomes `snapdojo/<class>/<project>-<id>/main.py` inside the open project,
  starting from their saved work or the teacher's starter code;
- **Run** it in the Run tool window, where `input()` is interactive (also *Tools → AulaHack*, `Ctrl+Alt+F10`,
  or the banner above `main.py`);
- **Run tests** (`Ctrl+Alt+F11`): each teacher test feeds its input lines to `input()` and compares
  what the program prints. `input()` prompts don't count, and trailing spaces and blank lines are ignored, the same
  rules as the web terminal. Each test is limited to 10 s (configurable) to catch infinite loops. The server judges
  the outputs, so the expected output of hidden tests never reaches the student, and the score (🧪 3/5)
  is shown to the teacher;
- **Hints**: after a failing test run, the Tests tab offers **💡 Get a hint**: an AI hint at the level the teacher allows
  (a nudge, then the concept and an experiment, then an explanation on another example, never the fix). The next hint
  unlocks after changing the code and running the tests again. Students can rate each hint 👍/👎;
- **Bug hunts**: if the teacher made the project a bug hunt, `main.py` starts as a program with a planted bug and the
  project shows a "🐞 Bug hunt" banner: run the tests, find what goes wrong, and fix it;
- **Save** (automatic every minute while the code changes) and **Turn in** to earn the project's points;
- **Chat** with the teacher about a project, in the **Chat** tab or from the banner above `main.py`. New messages in the
  current class show a notification and an unread count.

## Code edited in two places

Students can also edit Python projects in the browser. Each project folder records what was last synced
(`.snapdojo.sync`), so the plugin knows which side changed. A newer web version replaces an untouched `main.py`. If both
changed, nothing is overwritten until the student picks one, and the other is kept as `backup-<date>.py`. The same
happens if another student logs in on a folder that isn't theirs. Projects whose `main.py` is open in the editor are
autosaved after an IDE restart without picking them in the panel again.

Python interpreter: *Settings → Tools → AulaHack* override, otherwise the project's Python
interpreter (PyCharm), otherwise `python3`/`python` from `PATH`. The login token is kept in the
IDE password safe.

## Teachers

On the AulaHack website, create a project and choose **🐍 Python mode**. Add tests as for Terminal
mode, and optionally import a `.py` starter or write one in the starter editor. Student code shows
up in the review screen with a code thumbnail in the gallery.

## Build / run

```bash
./gradlew buildPlugin          # -> build/distributions/snapdojo-pycharm-0.1.0.zip
./gradlew runIde -PopenProject=/some/folder   # sandbox IDE with the plugin
```

Install the zip with *Settings → Plugins → ⚙ → Install Plugin from Disk…*.

`gradle.properties` → `localIdePath` points at the IDE to compile against. It is currently the local
IntelliJ IDEA 2026.3; a PyCharm install folder works too. Requires JDK 25 (e.g. the IDE's `jbr`).
The plugin only depends on the base platform, so it also works in IntelliJ IDEA, CLion and similar IDEs.

## Server changes it relies on

- `POST /api/auth/student` with `{"code", "wantToken": true}` returns a session token;
- every API call also accepts `Authorization: Bearer <token>` (the web app keeps using the cookie);
- assignment mode `python`: `starter_xml` / submission `xml` hold Python source text.
