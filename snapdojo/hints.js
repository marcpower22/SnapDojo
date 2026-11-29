// Graded hints for students, with the teacher setting the ceiling.
//
// Levels (the teacher caps them per project with assignments.hint_level; 0 = hints off):
//   1 nudge   - a question that turns the student's attention to the behaviour that is wrong
//   2 focus   - names the concept and the part of their program to look at, plus a small experiment to try
//   3 explain - explains the concept on a different, tiny example, and points at the line
// No level gives the fix or corrected code.
//
// Rules that keep it a learning loop rather than an answer machine:
//   - a hint needs a failing test run; the next one needs a *new* run with *changed* code
//   - the level goes up while the student isn't progressing, and back to 1 when their score improves
//   - the hint builds on the cached diagnosis of the run (the same one the teacher sees in the class pulse)
//     and on the hints already given, so it doesn't repeat itself
//   - the model never sees the student's name, nor the expected output of hidden tests
const db = require('./db');
const insights = require('./insights');

const LEVELS = { 1: 'nudge', 2: 'focus', 3: 'explain' };
const DEFAULT_LEVEL = 2;

const cols = db.prepare('PRAGMA table_info(assignments)').all().map(c => c.name);
if (!cols.includes('hint_level')) db.exec(`ALTER TABLE assignments ADD COLUMN hint_level INTEGER NOT NULL DEFAULT ${DEFAULT_LEVEL}`);
db.exec(`
CREATE TABLE IF NOT EXISTS hints (
  id             INTEGER PRIMARY KEY,
  assignment_id  INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempt_id     INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  level          INTEGER NOT NULL,
  data           TEXT NOT NULL,          -- JSON: {hint, experiment, concept}
  helpful        INTEGER,                -- student's rating: 1 / 0 / NULL
  created_at     INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_hints_assignment ON hints(assignment_id, student_id, id);
`);

const parseTests = a => { try { return JSON.parse(a.tests || 'null') || []; } catch (_) { return []; } };
const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };
const rowToHint = h => ({ id: h.id, level: h.level, attempt_id: h.attempt_id, helpful: h.helpful === null ? null : !!h.helpful,
  created_at: h.created_at, ...JSON.parse(h.data) });

function studentRuns(aid, sid) {
  return db.prepare('SELECT id, student_id, code_hash, passed, total, full_run, results, created_at FROM attempts WHERE assignment_id = ? AND student_id = ? ORDER BY id')
    .all(aid, sid).map(r => ({ ...r, results: JSON.parse(r.results) }));
}
const hintsOf = (aid, sid) => db.prepare('SELECT * FROM hints WHERE assignment_id = ? AND student_id = ? ORDER BY id').all(aid, sid);

// can this student get a hint now, and at which level?
function status(a, sid) {
  const max = a.hint_level ?? DEFAULT_LEVEL;
  const runs = studentRuns(a.id, sid);
  const given = hintsOf(a.id, sid);
  const last = runs[runs.length - 1];
  const prev = given[given.length - 1];
  const base = { max, levels: LEVELS, given: given.length };
  if (!max) return { ...base, available: false, reason: 'Your teacher has turned hints off for this project.' };
  if (!insights.aiAvailable()) return { ...base, available: false, reason: 'Hints are not available on this server.' };
  if (!last) return { ...base, available: false, reason: 'Run the tests first. A hint looks at what your program does.' };
  if (last.passed === last.total && last.full_run) return { ...base, available: false, reason: 'All tests pass, no hint needed! 🎉' };
  if (last.passed === last.total) return { ...base, available: false, reason: 'Run all the tests first.' };
  let level = 1;
  if (prev) {
    const prevRun = runs.find(r => r.id === prev.attempt_id);
    if (last.id === prev.attempt_id || (prevRun && last.code_hash === prevRun.code_hash))
      return { ...base, available: false, reason: 'Try a change to your code based on the last hint, then run the tests again to unlock the next one.' };
    const improved = prevRun && last.passed > prevRun.passed;
    level = improved ? 1 : Math.min(max, prev.level + 1);
  }
  return { ...base, available: true, level, attempt_id: last.id };
}

const HINT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['hint', 'experiment', 'concept'],
  properties: {
    hint: { type: 'string', description: 'The hint, 1-3 short sentences, speaking to the student as "you".' },
    experiment: { type: 'string', description: 'Level 2-3 only: one small thing to try or observe that lets them SEE the problem (e.g. print a value and predict it first). Never the fix. Empty at level 1.' },
    concept: { type: 'string', description: 'The concept involved, 1-4 words.' },
  },
};

const SYSTEM = `You are a patient programming tutor giving ONE hint to a young student whose program fails some tests.
Your goal is that the student finds and fixes the problem THEMSELVES. Their teacher has set how much help you may give.
Hint levels:
  1 nudge: ask one question that turns their attention to what the program does differently from what they expect. Do not name the line or the concept.
  2 focus: name the concept and the part of their program to look at, and suggest one small experiment that makes the problem visible.
  3 explain: explain the concept on a DIFFERENT tiny example (other names, other task), then point at the line in their program to look at again.
Never write the corrected code, never say exactly what to change, never reveal expected outputs that the student cannot see.
Do not repeat earlier hints: they did not unlock it, so take another angle. Be warm and brief. No markdown headings.`;

function prompt(a, tests, run, code, diag, earlier, level, bug) {
  const failing = run.results.filter(r => !r.pass).map(r => {
    const t = tests[r.id] || {};
    return t.public
      ? `Test ${r.id + 1} (public)\n  input: ${JSON.stringify(t.input)}\n  expected output: ${JSON.stringify(t.expected)}\n  their output: ${JSON.stringify(r.output)}${r.error ? `\n  error: ${r.error}` : ''}`
      : `Test ${r.id + 1} (hidden - the student can't see the expected output, do not reveal it)\n  input: ${JSON.stringify(t.input)}\n  their output: ${JSON.stringify(r.output)}${r.error ? `\n  error: ${r.error}` : ''}`;
  }).join('\n');
  return `Hint level to give: ${level} (${LEVELS[level]})
Assignment: ${a.title}
Instructions: ${a.description || '(none)'}
Language: ${a.mode === 'terminal' ? 'Snap! blocks (shown to you as Python-style code; talk about blocks, e.g. "the join block")' : a.mode}

The student's program:
${code}

Failing tests:
${failing}
${bug ? `\nThis is a bug hunt: the student got a program with one planted bug and must find and fix it. The planted bug (for you only, never name it at level 1): ${bug.title} - ${bug.explanation}` : ''}
${diag ? `\nWhat seems to be going on (for you only, don't quote it): ${diag.misconception} - concept: ${diag.concept}.` : ''}
${earlier.length ? `\nHints already given, which did not solve it yet:\n${earlier.map(h => `- level ${h.level}: ${h.hint}${h.experiment ? ` (experiment: ${h.experiment})` : ''}${h.helpful === false ? ' [student said: not helpful]' : ''}`).join('\n')}` : ''}`;
}

const pending = new Set();

async function request(a, sid) {
  const st = status(a, sid);
  if (!st.available) fail(409, st.reason);
  const key = `${a.id}:${sid}`;
  if (pending.has(key)) fail(409, 'Your hint is on its way…');
  pending.add(key);
  try {
    const tests = parseTests(a);
    const runs = studentRuns(a.id, sid);
    const run = runs.find(r => r.id === st.attempt_id);
    const code = insights.codeOf(run.code_hash);
    if (!code) fail(400, 'Save your project and run the tests again.');
    let diag = null;
    try { diag = await insights.diagnose(a, tests, runs, run); } catch (e) { console.error('hint diagnose:', e.message); }
    const earlier = hintsOf(a.id, sid).map(rowToHint);
    const out = await insights.chatJSON(SYSTEM, prompt(a, tests, run, code, diag, earlier, st.level, a.bug_variants ? require('./bugs').variantFor(a, sid) : null), 'hint', HINT_SCHEMA);
    const data = { hint: String(out.hint || '').slice(0, 1200), experiment: st.level >= 2 ? String(out.experiment || '').slice(0, 600) : '',
      concept: String(out.concept || '').slice(0, 60) };
    if (!data.hint) fail(502, 'The hint came back empty. Try again.');
    const r = db.prepare('INSERT INTO hints (assignment_id, student_id, attempt_id, level, data) VALUES (?,?,?,?,?)')
      .run(a.id, sid, run.id, st.level, JSON.stringify(data));
    return rowToHint(db.prepare('SELECT * FROM hints WHERE id = ?').get(r.lastInsertRowid));
  } finally { pending.delete(key); }
}

const forStudent = (a, sid) => ({ hints: hintsOf(a.id, sid).map(rowToHint), status: status(a, sid) });

function forTeacher(a) {
  return db.prepare(`SELECT h.*, u.name, u.avatar, t.passed, t.total FROM hints h JOIN users u ON u.id = h.student_id
    JOIN attempts t ON t.id = h.attempt_id WHERE h.assignment_id = ? ORDER BY h.id DESC`).all(a.id)
    .map(h => ({ ...rowToHint(h), student_id: h.student_id, name: h.name, avatar: h.avatar, passed: h.passed, total: h.total }));
}

function rate(hintId, sid, helpful) {
  const h = db.prepare('SELECT * FROM hints WHERE id = ?').get(hintId);
  if (!h || h.student_id !== sid) fail(404, 'Hint not found');
  db.prepare('UPDATE hints SET helpful = ? WHERE id = ?').run(helpful === null ? null : helpful ? 1 : 0, h.id);
}

module.exports = { status, request, forStudent, forTeacher, rate, LEVELS, DEFAULT_LEVEL };
