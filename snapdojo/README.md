# SnapDojo 🧩

A ClassDojo-style classroom for coding with [Snap!](https://snap.berkeley.edu).

- **Teachers** create classes, add students (each gets a 6-letter login code), award
  points for coding behaviors (problem solving, creativity, helping others…), post
  projects with an optional Snap! starter, and review student work right inside Snap!
  with stars + feedback. Great projects can be shared to the class story.
- **Students** log in with their code, build their own monster character, open projects in Snap!
  (auto-saved every 45 s), turn them in for points and read feedback.

## 🎨 Character maker

Teachers and students click their picture in the top bar to customise their monster: colour, body, eyes, head, mouth,
belly, accessory and background, with live previews and a 🎲 Surprise me button. Parts are drawn in `public/avatar.js`;
`users.avatar` stores either a random seed or the chosen part indexes, so only ever append new options to a part.

## Snap! modes (chosen by the teacher per project)

- **🎮 Game mode** – classic Snap! with stage, sprites, motion, looks, sound and pen.
- **💻 Terminal mode** – Snap! as a "real code" environment. Still blocks, but:
  - the stage and sprite corral are replaced by a **text terminal** (▶ Run / ■ Stop / Clear);
  - a **Terminal** palette adds `print` (variadic, like Python's `print(a, b)`), `write`
    (no newline), `input "prompt"` (a reporter that waits for a typed line) and `clear terminal`;
    `ask and wait` / `answer` are also routed to the terminal;
  - game-engine blocks are hidden (motion, looks, sound, pen, clones, sprite sensing…);
    control, operators, variables, lists and custom blocks stay;
  - runtime errors are printed to the terminal like a traceback;
  - a **Code** tab shows a live, read-only Python-style translation of the scripts
    (lists are converted to 0-based indexing, `join` becomes an f-string, etc.).

  - **🧪 Tests**: the teacher adds tests to a terminal project (input lines + expected output,
    each *public* or *hidden*). Students run them from the terminal's **Tests** tab: the program
    is started like ▶ Run, each input line is fed to `input` / `ask`, and everything printed is
    compared (trailing spaces / blank lines ignored, prompts not counted). Public tests show the
    input, expected output and the student's output; hidden tests show only the student's output
    and ✅/❌. Expected outputs of hidden tests never leave the server — it does the judging
    (`POST /api/assignments/:id/check`) and stores the last score, shown to the teacher as 🧪 3/5.

  Implemented in `public/snap-terminal.js`, loaded by `embed.html?mode=terminal`.
- **🐢 Logo mode** – the real [jslogo](https://github.com/inexorabletash/jslogo) interpreter
  (no Snap! involved):
  - jslogo's turtle canvas with a **`?` command line** (Enter to run, ↑/↓ history) and a
    **Program** editor (CodeMirror with Logo highlighting, ▶ Run / Ctrl+Enter, ■ Stop, Clear screen);
  - side tabs for **Procedures** (everything defined with `TO … END`, with "Add to program"),
    **History**, jslogo's **Examples** and the **Reference** (`language.html`);
  - the project saved for a student is the Logo program text; the thumbnail is the drawing.
    Teachers can import a `.logo`/`.txt` program as a starter.

  Implemented in `public/logo.html`, which loads jslogo from `../jslogo-main` (served at `/jslogo`).

- **🐍 Python mode** – real Python text programs, done in **PyCharm** with the SnapDojo plugin
  (`../snapdojo-pycharm`): students log in with their code, open the project as `main.py`, run it
  (interactive `input()`), run the tests and turn it in from the IDE. Tests work as in Terminal mode
  (hidden expected outputs stay on the server). Students can also do all of this in the browser:
  **▶ Run** (input lines typed in advance) and **🧪 Run tests** under the code editor, using
  [Pyodide](https://pyodide.org) (CPython in WebAssembly, served from `node_modules`; run `npm install`). The code runs
  in a web worker on the student's machine, with a 5 s limit per run. Teachers write the starter and read
  submissions in a plain code editor. API clients can log in with `wantToken: true` and send
  `Authorization: Bearer <token>`.

## Attempt history

Every test run by a student (from the web terminal or PyCharm, full or single-test) is logged in the `attempts`
table: per-test pass/fail, the student's output and error, and a reference to the code it ran. Code is stored once per
distinct version in `code_snapshots`: Python/Logo source as-is, and for Snap! terminal projects the readable
Python-style view of the blocks. `submissions.tests_passed/total` still holds the latest full-run score.

Teacher-only endpoints:
- `GET /api/assignments/:id/attempts[?student=<id>]`: per-student summary (attempts, distinct code versions,
  best/last score, when it was first solved) plus the attempt timeline, without code;
- `GET /api/attempts/:id`: one attempt including its code.

## 💬 Project chat

Each student has a private thread with their teacher on every project. Students ask from **💬 Ask teacher** in the web
editor. Teachers answer from **💬 Chat** on the review screen, or from the 💬 button on the project page (which also works
when the student hasn't saved anything yet). Unread messages show as a badge on both sides; open chats refresh every 4 s.
`GET` / `POST /api/assignments/:id/messages` (teachers add `?student=<id>`). The PyCharm plugin has the same chat in its
**Chat** tab.

## 🔄 Live sync (teachers)

In a student's project review screen, **🔄 Sync** asks the student's *open* project to save right away, including
unsaved edits, and then loads that version. While a project is open, the web editor checks for requests every 3 s and
the PyCharm plugin every 4 s (`GET /api/assignments/:id/sync`). The student sees a small "👀 Your teacher is looking at
your project" notice. If the student doesn't have the project open, or doesn't answer within 10 s, the teacher gets their
last saved version and a message saying so (`POST /api/submissions/:id/sync`).

## 📊 Class pulse (teachers)

On any project with tests, **📊 Class pulse** shows how the class is doing, built from the attempt history:

- **Status, no AI needed, refreshed every 30 s:** each student is *stuck* (≥ 3 full runs without a better score),
  *working*, *solved* (latest full run passes) or *not started*, with the reason ("3 runs at 0/2 without improvement,
  code unchanged"). A bar per test shows how many students currently fail it.
- **Shared misconceptions (AI, on demand):** two reasoning steps (`insights.js`):
  1. *Diagnose* each struggling student's latest failing run: code, failing tests with expected vs. actual output,
     and their previous code version, to see what they tried. Students who solved it after failing are diagnosed on
     their last failing run, so they can be suggested as peer helpers. Diagnoses are cached per run, so re-analysing
     only pays for new runs.
  2. *Group* the diagnoses across the class: each group gets the shared misconception, the students, possible helpers,
     an anonymous code excerpt to discuss, Socratic questions to ask, and *options* for the next lesson.

  How it avoids doing the teacher's or the student's job: the model sees anonymous labels (S1, S2…), never names. It is
  told never to write corrected code or rank students. The server checks group membership (members are still
  struggling; helpers really solved it). The teacher marks each group 👍 accurate / 👎 not accurate.

## 💡 Hints for students

On projects with tests, students can ask for a hint after a failing test run, in the web sidebar or in PyCharm (`hints.js`).
The teacher sets the most help allowed per project (in the project form, or live from the class pulse):

| Level | Hint |
|---|---|
| 0 Off | no hints |
| 1 Nudge | a question that turns their attention to what the program does wrong |
| 2 Focus *(default)* | names the concept and the part of the program to look at, plus a small experiment to try |
| 3 Explain | explains the concept on a *different* tiny example, then points at the line |

No level gives the fix. Rules that keep it a learning loop:
- the next hint unlocks only after the student **changes their code and runs the tests again**;
- the level goes up while they aren't progressing (up to the teacher's limit) and back to *Nudge* when their score improves;
- each hint builds on the cached diagnosis of the run (the same one the class pulse uses) and on the earlier hints, so it
  takes a new angle;
- the model never sees the student's name or the expected output of hidden tests.

Students rate hints 👍/👎. Teachers see every hint, its level, the score at the time and the rating in the class pulse,
and the AI's class analysis knows how many hints each student used.

Enable it (and the class pulse) with `OPENAI_API_KEY`, set in the environment or in `snapdojo/.env` (ignored by git; read by `npm start`).

## 🐞 Bug hunts (read and fix, don't write from scratch)

Any 🐍 Python project with tests can become a bug hunt (**🐞 Make it a bug hunt** on the project page, `bugs.js`):

1. The teacher pastes the **working solution**. Only the teacher sees it. The server runs it against the tests: it must pass all of them.
2. They pick the **concept to practise** (off-by-one, type conversion, conditions…) and a difficulty, then let the AI
   **propose bugs** or **write one themselves**.
3. The server **runs every bug against the tests** and the teacher sees, for each bug: a diff against the solution,
   what it teaches, what students will observe, and warnings. Warnings appear when a bug passes every test
   (undetectable), only causes a syntax error, changes more than 3 lines, or has a comment pointing at it. They
   approve, edit or drop each one.
4. **Same bug for everyone**, or **spread different bugs across the class**, with a preview of who gets which bug.
   This lets students explain their bug to a classmate who had a different one.

Students start from their planted bug, in the browser or in PyCharm, with a "🐞 Bug hunt: find and fix it" banner. Their
saved work is never replaced. The solution and bug descriptions never reach students. The diagnosis, hints and class
analysis are told which bug each student got, so they can tell "hasn't found it" from "introduced a new problem". The
class pulse shows how many students fixed each bug.

Checking runs Python on the server (`PYTHON`, default `python3`) with `py/test_runner.py` (same rules as the plugin), a
5 s limit per test and a temporary folder. Only the teacher's own code and AI proposals for their project run this way,
never student code. Optional: `OPENAI_MODEL` (default `gpt-4.1-mini`) and `OPENAI_BASE_URL`. Without a key
the status and test views still work.

## 🤖 Teacher agent in the IDE (ACP, for JetBrains Air / AI Assistant)

`acp/snapdojo-agent.js` is an [Agent Client Protocol](https://agentclientprotocol.com) agent, written in Node with no
dependencies. Teachers talk to their class data from the IDE's AI chat:

> *Why is Bo stuck on Sum?* · *What should I recap tomorrow?* · *Raise hints to Explain for the loops project* ·
> *Remember to check on Ana on Monday*

It answers in several steps with tools on the SnapDojo API. Each step shows up in the chat:

| Tool | What it does |
|---|---|
| `overview` | classes, students, projects |
| `class_pulse` | statuses, failing tests, the misconception analysis and the teacher's verdicts |
| `analyze_misconceptions` | runs a fresh analysis on the server |
| `student_detail` | one student's run timeline, latest code, failing outputs, hints and ratings |
| `bug_hunt` | planted bugs and who got which |
| `set_hint_level` | **asks the teacher's permission** first (ACP `session/request_permission`) |
| `save_note` | notes kept in `~/.snapdojo/teacher-notes.json` and recalled in every later session |

Same rules as the rest of SnapDojo: it gives a read with evidence and options, and the teacher decides. **Student names
never reach the model.** Names (including ones the teacher types) become `Student_<id>` before any request, and turn back
into names before the teacher sees the answer.

Setup:

```bash
npm run agent:install   # adds "SnapDojo Teacher" to ~/.jetbrains/acp.json, creates ~/.snapdojo/agent.json
# fill ~/.snapdojo/agent.json: snapdojo_url, snapdojo_email, snapdojo_password (your teacher login), openai_api_key
# restart the IDE and pick "SnapDojo Teacher" in the AI chat / Air agent picker
```

The settings can also come from env vars (`SNAPDOJO_URL`, `SNAPDOJO_EMAIL`, `SNAPDOJO_PASSWORD`, `OPENAI_API_KEY`,
`OPENAI_MODEL`, `OPENAI_BASE_URL`). The agent logs in with `POST /api/auth/login` and `wantToken: true`.

## Run

```bash
npm install
npm start            # http://localhost:3000
```

Requires Node ≥ 22.9 (uses the built-in `node:sqlite`). Snap! is served from
`../Snap-12.4.0` by default; override with `SNAP_DIR=/path/to/snap`. jslogo is served
from `../jslogo-main`; override with `JSLOGO_DIR=/path/to/jslogo`.

Other env vars: `PORT`, `DATA_DIR` (default `./data`, holds the SQLite DB),
`SESSION_SECRET`.

## How the Snap! integration works

`public/embed.html` is a copy of Snap!'s own page with `<base href="/snap/">`, loaded
in a same-origin iframe. The app talks to `window.snapIDE` directly using Snap!'s API
(`loadProjectXML`, `getProjectXML`, `unsavedChanges`, `stage.thumbnail`). Projects are
stored as Snap! XML in SQLite; a stage thumbnail is saved for galleries and the story.
The Snap! folder itself is not modified.

`public/snap-theme.js` re-skins Snap!'s canvas with the site's design tokens: white panes on a
light grey ground, plum ink, the `definitiu.jpeg` accents and the system sans-serif font. Snap!'s own "Looks" switches and saved settings all
map to this theme. The terminal (`snap-terminal.js`), Logo (`logo.html`) and Python editors use the same
tokens: white toolbars with the site's buttons and pill tabs, and a plum screen for output and code.
