// Class pulse: how a class is doing on one assignment, built from the attempt history.
//
// 1. pulse()    - deterministic, no AI: each student's status (solved / working / stuck / not started) and
//                 which tests the class is failing.
// 2. analyze()  - two-step LLM reasoning:
//      a. diagnose each struggling student's latest failing run (code + failing tests + how their code changed),
//         and the last failing run of students who later solved it (they can become peer helpers).
//         Diagnoses are cached per attempt, so re-analysing only pays for new runs.
//      b. group those diagnoses across the class into misconceptions, with questions the teacher can ask and
//         options for the next lesson.
//    The model only ever sees anonymous labels (S1, S2…), never names. It is told to describe, not to fix:
//    no corrected code, no ranking of students, options rather than decisions.
const db = require('./db');

const OPENAI_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const aiAvailable = () => !!process.env.OPENAI_API_KEY;

const STUCK_RUNS = 3;        // full runs without a better score -> stuck
const MAX_CODE_CHARS = 6000; // per code version sent to the model

db.exec(`
CREATE TABLE IF NOT EXISTS diagnoses (
  attempt_id  INTEGER PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
  data        TEXT NOT NULL,             -- JSON from the diagnose step
  model       TEXT NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS insights (
  id              INTEGER PRIMARY KEY,
  assignment_id   INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  last_attempt_id INTEGER NOT NULL,      -- newest attempt included in the analysis
  data            TEXT NOT NULL,         -- JSON: {observations, groups:[…, verdict]}
  model           TEXT NOT NULL,
  created_at      INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_insights_assignment ON insights(assignment_id, id);
`);

const parseTests = a => { try { return JSON.parse(a.tests || 'null') || []; } catch (_) { return []; } };

// ---------------------------------------------------------------- deterministic pulse
function studentTimelines(a, classId) {
  const students = db.prepare(`SELECT u.id, u.name, u.avatar FROM users u JOIN enrollments e ON e.student_id = u.id
    WHERE e.class_id = ? ORDER BY u.name COLLATE NOCASE`).all(classId);
  const rows = db.prepare(`SELECT id, student_id, code_hash, passed, total, full_run, results, created_at
    FROM attempts WHERE assignment_id = ? ORDER BY id`).all(a.id);
  const by = new Map(students.map(s => [s.id, []]));
  for (const r of rows) if (by.has(r.student_id)) by.get(r.student_id).push({ ...r, results: JSON.parse(r.results) });
  return students.map(s => ({ ...s, runs: by.get(s.id) }));
}

function statusOf(runs, testCount) {
  if (!runs.length) return { status: 'not_started', reason: 'No test runs yet' };
  const full = runs.filter(r => r.full_run);
  const last = full[full.length - 1];
  if (last && last.passed === last.total) {
    const fails = full.filter(r => r.passed < r.total).length;
    return { status: 'solved', reason: fails ? `Solved after ${fails} failing run${fails > 1 ? 's' : ''}` : 'Solved on the first full run' };
  }
  // runs since the best score last went up
  let best = -1, since = 0;
  for (const r of full) { if (r.passed > best) { best = r.passed; since = 0; } else since++; }
  if (full.length >= STUCK_RUNS && since >= STUCK_RUNS - 1) {
    const versions = new Set(full.slice(-STUCK_RUNS).map(r => r.code_hash)).size;
    return { status: 'stuck', reason: `${since + 1} runs at ${best}/${testCount} without improvement`
      + (versions === 1 ? ', code unchanged' : `, ${versions} code versions tried`) };
  }
  return { status: 'working', reason: last ? `Last run ${last.passed}/${last.total}` : 'Only single tests run so far' };
}

function pulse(a, classId) {
  const tests = parseTests(a);
  const timelines = studentTimelines(a, classId);
  const hintCount = new Map(db.prepare(`SELECT student_id, COUNT(*) AS n, MAX(level) AS top FROM hints WHERE assignment_id = ?
    GROUP BY student_id`).all(a.id).map(h => [h.student_id, h]));
  const students = timelines.map(s => {
    const full = s.runs.filter(r => r.full_run);
    const h = hintCount.get(s.id);
    const last = full[full.length - 1];
    return { id: s.id, name: s.name, avatar: s.avatar, ...statusOf(s.runs, tests.length), runs: s.runs.length,
      code_versions: new Set(s.runs.map(r => r.code_hash).filter(Boolean)).size,
      last_at: s.runs.length ? s.runs[s.runs.length - 1].created_at : null,
      last_passed: last ? last.passed : null,
      failing_tests: last ? last.results.filter(r => !r.pass).map(r => r.id) : [],
      hints: h ? h.n : 0, hint_top: h ? h.top : 0,
      ...(a.bug_variants ? (v => (v ? { bug_index: v.index, bug: v.title } : {}))(plantedBug(a, s.id)) : {}) };
  });
  // which tests the class fails, by each student's latest result for that test
  const testStats = tests.map((t, i) => {
    let tried = 0, failing = 0;
    for (const s of timelines) {
      const lastFor = [...s.runs].reverse().map(r => r.results.find(x => x.id === i)).find(Boolean);
      if (lastFor) { tried++; if (!lastFor.pass) failing++; }
    }
    return { id: i, input: t.input, public: !!t.public, tried, failing };
  });
  const lastAttempt = db.prepare('SELECT MAX(id) AS id FROM attempts WHERE assignment_id = ?').get(a.id).id || 0;
  return { students, tests: testStats, last_attempt_id: lastAttempt, timelines };
}

// ---------------------------------------------------------------- OpenAI
async function chatJSON(system, user, name, schema) {
  const res = await fetch(`${OPENAI_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: OPENAI_MODEL, temperature: 0.2,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = await res.json().catch(() => ({}));
  const err = msg => Object.assign(new Error(msg), { status: 502 });
  if (!res.ok) throw err(`AI request failed (${res.status}): ${body.error?.message || 'unknown error'}`);
  const text = body.choices?.[0]?.message?.content;
  try { return JSON.parse(text); } catch (_) { throw err('AI returned an unreadable answer'); }
}

const obj = (props, req = Object.keys(props)) => ({ type: 'object', properties: props, required: req, additionalProperties: false });
const S = { type: 'string' };
const arr = items => ({ type: 'array', items });

const DIAGNOSE_SCHEMA = obj({
  misconception: { ...S, description: 'Short, concept-level label, e.g. "input() returns text, not a number". Reusable across students.' },
  concept: { ...S, description: 'The CS concept involved, 1-4 words, e.g. "type conversion", "loop bounds".' },
  explanation: { ...S, description: '1-2 sentences for the teacher: what the student seems to believe and how the evidence shows it.' },
  evidence: { ...S, description: 'The 1-6 lines of the student code that show it, copied verbatim. Empty if none.' },
  trajectory: { ...S, description: 'One sentence on how their attempts evolved (e.g. "changing the print, not the cause"). Empty if only one version.' },
  confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
});

const CLUSTER_SCHEMA = obj({
  observations: arr({ ...S, description: 'A class-level observation the teacher could not easily see student by student.' }),
  groups: arr(obj({
    title: { ...S, description: 'The shared misconception, phrased as what students believe.' },
    concept: S,
    summary: { ...S, description: '1-2 sentences: what these students have in common, with evidence.' },
    students: arr({ ...S, description: 'Labels (S1, S2…) of students CURRENTLY showing this.' }),
    helpers: arr({ ...S, description: 'Labels of students who had this same issue earlier and since solved it.' }),
    example: { ...S, description: 'A short anonymous code excerpt (from the diagnoses) to discuss with the class. Never corrected code.' },
    questions: arr({ ...S, description: 'A Socratic question the teacher can ask to make students discover the issue. Never reveals the fix.' }),
    options: arr({ ...S, description: 'An option for the next lesson (e.g. 5-minute recap, pair helpers, a predict-the-output exercise). An option, not an instruction.' }),
  })),
});

const DIAGNOSE_SYSTEM = `You help a programming teacher understand why a student's program fails the teacher's tests.
You diagnose the underlying misconception - the wrong belief about how programming works - not just the symptom.
Write for the teacher, in plain language. Never write corrected code or the fix: the teacher and student must find it.
If the code or evidence is unclear, say so and use low confidence instead of guessing.`;

const CLUSTER_SYSTEM = `You help a programming teacher see their class as a whole.
You receive per-student diagnoses of why their programs fail (students are anonymous labels).
Group students who share the same underlying misconception; a group can have one student if the issue is distinct.
Students solved since their diagnosis are possible helpers, not group members.
Rules: describe what you see and offer options - the teacher decides. Never write corrected code.
Questions must make students think, not tell them the answer. Do not rank or judge students.
Keep each text short: teachers read this between lessons.`;

// ---------------------------------------------------------------- analysis
function codeOf(hash) {
  if (!hash) return null;
  const r = db.prepare('SELECT code FROM code_snapshots WHERE hash = ?').get(hash);
  return r ? r.code.slice(0, MAX_CODE_CHARS) : null;
}

function diagnosisPrompt(a, tests, runs, target) {
  const failing = target.results.filter(r => !r.pass).map(r => {
    const t = tests[r.id] || {};
    return `Test ${r.id + 1}\n  input lines:\n${indent(t.input)}\n  expected output:\n${indent(t.expected)}\n`
      + `  student output:\n${indent(r.output)}` + (r.error ? `\n  error:\n${indent(r.error)}` : '');
  }).join('\n\n');
  const before = runs.filter(r => r.id < target.id);
  const prevHash = [...before].reverse().map(r => r.code_hash).find(h => h && h !== target.code_hash);
  const prev = codeOf(prevHash);
  const bug = plantedBug(a, target.student_id);
  return `Assignment: ${a.title}\nInstructions: ${a.description || '(none)'}\nLanguage: ${a.mode === 'terminal' ? 'Snap! blocks, shown as Python-style code' : a.mode}
${bug ? `\nThis is a bug-hunt exercise: the student received a working program with ONE planted bug and has to fix it.
Planted bug: ${bug.title} - ${bug.explanation}
Diagnose why they have not fixed it yet: did they not find it, misread it, or introduce a new problem?\n` : ''}
Student's code (run ${before.length + 1}, ${new Set([...before, target].map(r => r.code_hash)).size} different code versions so far):
${target.code}

Failing tests:
${failing}
${prev ? `\nTheir previous code version, to see what they tried:\n${prev}` : ''}`;
}
// the planted bug of a bug-hunt project for this student (lazy require: bugs.js requires this module)
function plantedBug(a, studentId) {
  if (!a.bug_variants || !studentId) return null;
  return require('./bugs').variantFor(a, studentId);
}

const indent = s => String(s ?? '').split('\n').map(l => '    ' + l).join('\n');

async function diagnose(a, tests, runs, target) {
  const cached = db.prepare('SELECT data FROM diagnoses WHERE attempt_id = ?').get(target.id);
  if (cached) return JSON.parse(cached.data);
  const code = codeOf(target.code_hash);
  if (!code) return null;
  const d = await chatJSON(DIAGNOSE_SYSTEM, diagnosisPrompt(a, tests, runs, { ...target, code }), 'diagnosis', DIAGNOSE_SCHEMA);
  db.prepare('INSERT OR REPLACE INTO diagnoses (attempt_id, data, model) VALUES (?,?,?)').run(target.id, JSON.stringify(d), OPENAI_MODEL);
  return d;
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

const running = new Set(); // assignment ids being analysed

async function analyze(a, classId) {
  if (!aiAvailable()) { const e = new Error('AI analysis is off: start the server with OPENAI_API_KEY set.'); e.status = 503; throw e; }
  if (running.has(a.id)) { const e = new Error('An analysis of this project is already running.'); e.status = 409; throw e; }
  running.add(a.id);
  try {
    const tests = parseTests(a);
    const p = pulse(a, classId);
    const statusById = new Map(p.students.map(s => [s.id, s]));
    // who to diagnose: current strugglers (latest failing run) and solvers who failed first (last failing full run)
    const jobs = [];
    p.timelines.forEach(s => {
      const st = statusById.get(s.id);
      const failingRuns = s.runs.filter(r => r.passed < r.total);
      if (!failingRuns.length) return;
      if (st.status === 'solved') {
        const lastFail = [...s.runs].reverse().find(r => r.full_run && r.passed < r.total);
        if (lastFail) jobs.push({ s, st, target: lastFail, solved: true });
      } else if (st.status !== 'not_started') {
        jobs.push({ s, st, target: failingRuns[failingRuns.length - 1], solved: false });
      }
    });
    if (!jobs.some(j => !j.solved)) {
      const e = new Error('Nobody is failing tests right now, so there is nothing to analyse.'); e.status = 400; throw e;
    }
    // anonymous labels, stable within one analysis
    const label = new Map(jobs.map((j, i) => [j.s.id, `S${i + 1}`]));
    const diagnoses = await mapLimit(jobs, 4, async j => {
      try { return await diagnose(a, tests, j.s.runs, j.target); }
      catch (e) { if (/AI request failed \((401|403|429)\)/.test(e.message)) throw e; console.error('diagnose:', e.message); return null; }
    });
    const lines = jobs.map((j, i) => {
      const d = diagnoses[i];
      if (!d) return null;
      return `${label.get(j.s.id)} [${j.solved ? 'SOLVED since - possible helper' : j.st.status.toUpperCase() + ': ' + j.st.reason}]${j.st.hints ? ` [${j.st.hints} AI hint(s) used, up to level ${j.st.hint_top}/3]` : ''}${j.st.bug ? ` [planted bug: ${j.st.bug}]` : ''}
  misconception: ${d.misconception} (concept: ${d.concept}, confidence: ${d.confidence})
  explanation: ${d.explanation}${d.trajectory ? `\n  trajectory: ${d.trajectory}` : ''}${d.evidence ? `\n  evidence:\n${indent(d.evidence)}` : ''}`;
    }).filter(Boolean);
    if (!lines.length) { const e = new Error('The AI could not diagnose any run. Try again in a moment.'); e.status = 502; throw e; }
    const counts = p.students.reduce((c, s) => (c[s.status] = (c[s.status] || 0) + 1, c), {});
    const testLines = p.tests.map(t => `Test ${t.id + 1}: ${t.failing}/${t.tried} students failing (input: ${JSON.stringify(t.input.slice(0, 80))})`).join('\n');
    const clusterPrompt = `Assignment: ${a.title}\nInstructions: ${a.description || '(none)'}
Class: ${p.students.length} students - ${counts.solved || 0} solved, ${counts.working || 0} working, ${counts.stuck || 0} stuck, ${counts.not_started || 0} not started.
${testLines}

Diagnoses:
${lines.join('\n\n')}`;
    const out = await chatJSON(CLUSTER_SYSTEM, clusterPrompt, 'class_pulse', CLUSTER_SCHEMA);
    // back from labels to student ids; drop labels the model invented
    // and enforce the roles: members are still struggling, helpers have solved it
    const idOf = new Map([...label].map(([id, l]) => [l, id]));
    const solved = new Set(jobs.filter(j => j.solved).map(j => j.s.id));
    const ids = (list, wantSolved) => [...new Set((list || []).map(l => idOf.get(String(l).trim())))]
      .filter(id => id && solved.has(id) === wantSolved);
    const data = {
      observations: (out.observations || []).slice(0, 5),
      groups: (out.groups || []).map(g => ({ ...g, students: ids(g.students, false), helpers: ids(g.helpers, true), verdict: null }))
        .filter(g => g.students.length),
      diagnosed: lines.length,
      labels: Object.fromEntries([...label].map(([id, l]) => [l, id])), // the model's texts mention S1, S2…
    };
    const r = db.prepare('INSERT INTO insights (assignment_id, last_attempt_id, data, model) VALUES (?,?,?,?)')
      .run(a.id, p.last_attempt_id, JSON.stringify(data), OPENAI_MODEL);
    return latestInsight(a.id, Number(r.lastInsertRowid));
  } finally { running.delete(a.id); }
}

function latestInsight(aid, id) {
  const r = id ? db.prepare('SELECT * FROM insights WHERE id = ?').get(id)
    : db.prepare('SELECT * FROM insights WHERE assignment_id = ? ORDER BY id DESC LIMIT 1').get(aid);
  return r ? { id: r.id, last_attempt_id: r.last_attempt_id, created_at: r.created_at, model: r.model, ...JSON.parse(r.data) } : null;
}

// teacher's verdict on one group: 'agree' | 'disagree' | null
function setVerdict(insightId, group, verdict) {
  const r = db.prepare('SELECT * FROM insights WHERE id = ?').get(insightId);
  if (!r) return null;
  const data = JSON.parse(r.data);
  if (!data.groups[group]) return null;
  data.groups[group].verdict = verdict;
  db.prepare('UPDATE insights SET data = ? WHERE id = ?').run(JSON.stringify(data), insightId);
  return r.assignment_id;
}

module.exports = { pulse, analyze, latestInsight, setVerdict, aiAvailable, model: () => OPENAI_MODEL, codeOf, diagnose, chatJSON };
