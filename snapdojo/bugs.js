// 🐞 Bug hunt: students fix a program instead of writing one.
//
// The teacher gives a working solution and the concept to practise. The AI proposes versions of that program with
// ONE realistic learner's bug each. The server runs every version against the project's tests, so the teacher sees
// whether the bug is detectable (some tests fail) before approving it. Approved bugs become the starter code: the same
// bug for everyone, or different bugs spread across the class (so students can later explain their bug to each other).
//
// The solution and the bug descriptions are teacher-only. They are also given to the diagnosis / hint steps
// (for the model only) so those know which bug was planted.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db');
const insights = require('./insights');

const PYTHON = process.env.PYTHON || 'python3';
const RUNNER = path.join(__dirname, 'py', 'test_runner.py');
const RUN_TIMEOUT_MS = 5000;
const MAX_OUT = 20000;

const cols = db.prepare('PRAGMA table_info(assignments)').all().map(c => c.name);
if (!cols.includes('solution')) db.exec('ALTER TABLE assignments ADD COLUMN solution TEXT');            // teacher-only
if (!cols.includes('bug_variants')) db.exec('ALTER TABLE assignments ADD COLUMN bug_variants TEXT');    // JSON, teacher-only
if (!cols.includes('bug_spread')) db.exec('ALTER TABLE assignments ADD COLUMN bug_spread INTEGER NOT NULL DEFAULT 0');

const parseTests = a => { try { return JSON.parse(a.tests || 'null') || []; } catch (_) { return []; } };
const variantsOf = a => { try { return JSON.parse(a.bug_variants || 'null') || []; } catch (_) { return []; } };
const normOut = s => String(s ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '');
const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };

// ---------------------------------------------------------------- running Python
// Only teacher-provided or AI-proposed code for the teacher's own project runs here, with a time limit.
function runOne(file, input) {
  return new Promise(resolve => {
    let out = '', err = '', done = false;
    const p = spawn(PYTHON, ['-I', '-u', RUNNER, file], { cwd: path.dirname(file), env: { PATH: process.env.PATH, PYTHONIOENCODING: 'utf-8' } });
    const finish = r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { p.kill('SIGKILL'); finish({ output: out, error: `Stopped after ${RUN_TIMEOUT_MS / 1000} s (endless loop, or an input() the test doesn't answer?)` }); }, RUN_TIMEOUT_MS);
    p.stdout.on('data', d => { if (out.length < MAX_OUT) out += d; });
    p.stderr.on('data', d => { if (err.length < MAX_OUT) err += d; });
    p.on('error', e => finish({ output: '', error: `Could not start ${PYTHON}: ${e.message}`, noPython: true }));
    p.on('close', code => finish({ output: out, error: code === 0 ? '' : (err.trim() || `exit code ${code}`) }));
    let inp = String(input || '').replace(/\r\n/g, '\n');
    if (inp && !inp.endsWith('\n')) inp += '\n';
    p.stdin.on('error', () => {}); // the program may exit before reading everything
    p.stdin.end(inp);
  });
}

async function runTests(code, tests) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapdojo-'));
  const file = path.join(dir, 'main.py');
  fs.writeFileSync(file, code);
  try {
    const results = await Promise.all(tests.map(async (t, i) => {
      const r = await runOne(file, t.input);
      if (r.noPython) fail(503, `Python isn't available on the server (${PYTHON}). Set PYTHON to its path.`);
      return { id: i, pass: !r.error && normOut(r.output) === normOut(t.expected), output: r.output.slice(0, 2000), error: r.error.slice(0, 1500) };
    }));
    return { passed: results.filter(r => r.pass).length, total: tests.length, results };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// lines changed between two programs (a cheap LCS on lines), to warn when a "bug" rewrites half the program
function changedLines(a, b) {
  const x = a.replace(/\s+$/, '').split('\n'), y = b.replace(/\s+$/, '').split('\n');
  const dp = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--)
    dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  return Math.max(x.length, y.length) - dp[0][0];
}

// what the teacher needs to know before approving a variant
async function verify(code, solution, tests) {
  const run = await runTests(code, tests);
  const warnings = [];
  if (run.passed === run.total) warnings.push('Passes every test: students can\'t see that anything is wrong. Add a test or pick another bug.');
  if (run.results.every(r => r.error && /SyntaxError|IndentationError/.test(r.error))) warnings.push('Doesn\'t even start (syntax error), so it practises reading errors more than the concept.');
  const changed = solution ? changedLines(solution, code) : 0;
  if (changed > 3) warnings.push(`Changes ${changed} lines: probably more than one bug.`);
  if (/\b(bug|fix|wrong|error here)\b/i.test(code.split('\n').filter(l => /#/.test(l)).join('\n'))) warnings.push('A comment seems to point at the bug.');
  return { ...run, changed, warnings };
}

// ---------------------------------------------------------------- AI proposals
const VARIANTS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['variants'],
  properties: {
    variants: {
      type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['title', 'concept', 'explanation', 'symptom', 'code'],
        properties: {
          title: { type: 'string', description: 'Teacher-facing name of the bug, e.g. "Loop stops one item early".' },
          concept: { type: 'string', description: 'The concept it practises, 1-4 words.' },
          explanation: { type: 'string', description: 'For the teacher: what was changed, and which misunderstanding it mirrors. 1-2 sentences.' },
          symptom: { type: 'string', description: 'What a student observes when running the tests. 1 sentence.' },
          code: { type: 'string', description: 'The COMPLETE program with exactly one bug. Everything else identical to the original.' },
        },
      },
    },
  },
};

const SYSTEM = `You design "find and fix the bug" exercises for a programming class.
Given a correct program, write versions of it that each contain exactly ONE realistic bug, the kind a learner really makes,
targeting the concept the teacher wants to practise.
Rules:
- Change as little as possible (ideally one line). Keep every other line, name, comment and blank line identical.
- The bug must make at least one of the given tests fail, ideally not all of them, so the student can compare cases.
- Prefer logic bugs that run but give wrong output over syntax errors, unless the concept is about errors.
- Do not add comments that point at the bug or say it is broken.
- Each version should have a different bug.`;

async function propose(a, { solution, concept, count, difficulty }) {
  if (!insights.aiAvailable()) fail(503, 'AI is off: start the server with OPENAI_API_KEY set.');
  const tests = parseTests(a);
  if (!tests.length) fail(400, 'Add tests to the project first: they show whether a bug is detectable.');
  if (!solution || !solution.trim()) fail(400, 'Paste a working solution first.');
  const base = await runTests(solution, tests);
  if (base.passed !== base.total) {
    const f = base.results.find(r => !r.pass);
    fail(400, `Your solution fails test ${f.id + 1}${f.error ? ` (${f.error.split('\n').filter(Boolean).pop()})` : ''}. It has to pass every test first.`);
  }
  const n = Math.max(1, Math.min(4, parseInt(count, 10) || 3));
  const user = `Concept to practise: ${concept || 'any common beginner mistake that fits this program'}
Difficulty: ${difficulty === 'subtle' ? 'subtle (one character or operator, needs careful reading)' : 'clear (an attentive beginner can spot it by comparing outputs)'}
Number of versions: ${n}
Assignment: ${a.title}
Instructions: ${a.description || '(none)'}

Tests (input lines -> expected output):
${tests.map((t, i) => `Test ${i + 1}: input ${JSON.stringify(t.input)} -> ${JSON.stringify(t.expected)}`).join('\n')}

Correct program:
${solution}`;
  const out = await insights.chatJSON(SYSTEM, user, 'bug_variants', VARIANTS_SCHEMA);
  const variants = (out.variants || []).slice(0, n).filter(v => v && typeof v.code === 'string' && v.code.trim());
  // verify each one by actually running it
  return Promise.all(variants.map(async v => ({
    title: String(v.title).slice(0, 120), concept: String(v.concept).slice(0, 60), explanation: String(v.explanation).slice(0, 600),
    symptom: String(v.symptom).slice(0, 300), code: v.code.slice(0, 50000), check: await verify(v.code, solution, tests),
  })));
}

// ---------------------------------------------------------------- saving & distributing
function save(a, { solution, variants, spread }) {
  const clean = (Array.isArray(variants) ? variants : []).slice(0, 8).filter(v => v && typeof v.code === 'string' && v.code.trim())
    .map(v => ({ title: String(v.title || 'Bug').slice(0, 120), concept: String(v.concept || '').slice(0, 60),
      explanation: String(v.explanation || '').slice(0, 600), symptom: String(v.symptom || '').slice(0, 300), code: v.code.slice(0, 50000) }));
  // the normal starter is left alone: students get their bug from variantFor(), and turning the hunt off restores it
  db.prepare('UPDATE assignments SET solution = ?, bug_variants = ?, bug_spread = ? WHERE id = ?')
    .run(typeof solution === 'string' && solution.trim() ? solution.slice(0, 50000) : null, clean.length ? JSON.stringify(clean) : null,
      spread ? 1 : 0, a.id);
  return clean;
}

// which planted bug a student gets: the same for everyone, or spread over the class by enrolment order
function variantIndex(a, studentId) {
  const vs = variantsOf(a);
  if (!vs.length) return -1;
  if (!a.bug_spread || vs.length === 1) return 0;
  const ids = db.prepare(`SELECT e.student_id FROM enrollments e JOIN assignments a ON a.class_id = e.class_id
    WHERE a.id = ? ORDER BY e.student_id`).all(a.id).map(r => r.student_id);
  const i = ids.indexOf(studentId);
  return (i < 0 ? studentId : i) % vs.length;
}
const variantFor = (a, studentId) => { const i = variantIndex(a, studentId); return i < 0 ? null : { index: i, ...variantsOf(a)[i] }; };

// teacher view of the bug hunt
function teacherInfo(a) {
  return { solution: a.solution || '', spread: !!a.bug_spread, variants: variantsOf(a) };
}

module.exports = { runTests, verify, propose, save, variantFor, variantIndex, variantsOf, teacherInfo, parseTests };
