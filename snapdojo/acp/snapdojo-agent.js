#!/usr/bin/env node
// SnapDojo teacher agent: an ACP (Agent Client Protocol) agent for JetBrains Air / AI Assistant.
//
// The teacher talks to it from the IDE: "how is my class doing on Sum?", "why is Bo stuck?", "raise hints to Explain".
// It reasons over several steps with tools on the SnapDojo API (class pulse, misconception analysis, a student's
// attempt history, hints given, bug hunts), and asks the teacher's permission before changing anything.
//
// Design rules (same as the rest of SnapDojo):
//   - it gives the teacher a read on the class, with evidence and options; the teacher decides;
//   - student names never reach the model: they become Student_<id> on the way out and names again on the way back;
//   - teacher notes are remembered between sessions (~/.snapdojo/teacher-notes.json).
//
// Protocol: JSON-RPC 2.0, one message per line on stdin/stdout. Logs go to stderr.
// Config (env, or ~/.snapdojo/agent.json with the same keys in lower case):
//   SNAPDOJO_URL (default http://localhost:3000), SNAPDOJO_EMAIL, SNAPDOJO_PASSWORD,
//   OPENAI_API_KEY, OPENAI_MODEL (default gpt-4.1-mini), OPENAI_BASE_URL
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const VERSION = '0.1.0';
const HOME_DIR = process.env.SNAPDOJO_HOME || path.join(os.homedir(), '.snapdojo');
const fileCfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(HOME_DIR, 'agent.json'), 'utf8')); } catch (_) { return {}; } })();
const cfg = k => process.env[k] || fileCfg[k.toLowerCase()] || '';
const SNAPDOJO_URL = (cfg('SNAPDOJO_URL') || 'http://localhost:3000').replace(/\/$/, '');
const OPENAI_URL = (cfg('OPENAI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/$/, '');
const OPENAI_MODEL = cfg('OPENAI_MODEL') || 'gpt-4.1-mini';
const NOTES_FILE = path.join(HOME_DIR, 'teacher-notes.json');
const MAX_STEPS = 10; // model requests per prompt turn
const log = (...a) => process.stderr.write(`[snapdojo-agent] ${a.join(' ')}\n`);

// ---------------------------------------------------------------- JSON-RPC over stdio
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const notify = (method, params) => send({ method, params });
let nextId = 1;
const pending = new Map(); // our requests to the client (session/request_permission)
function request(method, params) {
  const id = `agent-${nextId++}`;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); send({ id, method, params }); });
}
const update = (sessionId, u) => notify('session/update', { sessionId, update: u });

// ---------------------------------------------------------------- SnapDojo API
let token = null;
async function login() {
  const email = cfg('SNAPDOJO_EMAIL'), password = cfg('SNAPDOJO_PASSWORD');
  if (!email || !password) throw new Error('Set SNAPDOJO_EMAIL and SNAPDOJO_PASSWORD (env or ~/.snapdojo/agent.json) to your teacher login.');
  const r = await fetch(`${SNAPDOJO_URL}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, wantToken: true }) }).catch(e => { throw new Error(`Can't reach SnapDojo at ${SNAPDOJO_URL} (${e.message})`); });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.token) throw new Error(`SnapDojo login failed: ${body.error || r.status}`);
  token = body.token;
}
async function api(method, url, body, retry = true) {
  if (!token) await login();
  const r = await fetch(SNAPDOJO_URL + url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401 && retry) { token = null; return api(method, url, body, false); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `SnapDojo request failed (${r.status})`);
  return data;
}

// ---------------------------------------------------------------- names <-> labels
// Every student the teacher has becomes Student_<id> for the model. Names in the teacher's messages are replaced
// before they are sent, and labels in the model's answers are turned back into names before the teacher sees them.
class Names {
  constructor() { this.byId = new Map(); }
  add(id, name) { this.byId.set(Number(id), name); }
  label(id) { return `Student_${id}`; }
  // teacher text -> model text
  hide(text) {
    let out = String(text);
    const names = [...this.byId].sort((a, b) => b[1].length - a[1].length); // longest first ("Ana Maria" before "Ana")
    for (const [id, name] of names) {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])`, 'giu'), this.label(id));
    }
    return out;
  }
  // model text -> teacher text
  show(text) { return String(text).replace(/Student_(\d+)/g, (m, id) => this.byId.get(Number(id)) || 'a student'); }
}

// ---------------------------------------------------------------- teacher notes (memory across sessions)
const readNotes = () => { try { return JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8')); } catch (_) { return []; } };
function addNote(text) {
  const notes = readNotes();
  const d = new Date(), p2 = n => String(n).padStart(2, '0'); // local time, as the teacher reads it
  notes.push({ at: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`, text: String(text).slice(0, 1000) });
  fs.mkdirSync(HOME_DIR, { recursive: true });
  fs.writeFileSync(NOTES_FILE, JSON.stringify(notes.slice(-200), null, 2));
  return notes.length;
}

// ---------------------------------------------------------------- tools
const LEVELS = ['off', 'nudge', 'focus', 'explain'];
const obj = (props, required = Object.keys(props)) => ({ type: 'object', properties: props, required, additionalProperties: false });
const AID = { type: 'integer', description: 'Project (assignment) id, from overview.' };

const TOOLS = {
  overview: {
    kind: 'read', title: () => 'Looking at your classes and projects',
    description: 'List the teacher\'s classes with their students (as labels) and projects (id, title, mode). Call this first to find ids.',
    params: obj({}),
    async run(s) {
      const { classes } = await api('GET', '/api/classes');
      const out = [];
      for (const c of classes) {
        const d = await api('GET', `/api/classes/${c.id}`);
        d.students.forEach(st => s.names.add(st.id, st.name));
        out.push({ class_id: c.id, class: c.name, students: d.students.map(st => s.names.label(st.id)),
          projects: d.assignments.map(a => ({ id: a.id, title: a.title, mode: a.mode, turned_in: a.submitted_count, to_review: a.to_review })) });
      }
      return { classes: out };
    },
  },
  class_pulse: {
    kind: 'read', title: a => `Reading the class pulse of project ${a.assignment_id}`,
    description: 'How the class is doing on a project with tests: each student\'s status (stuck/working/solved/not started) with the reason, hints used and planted bug; which tests fail; the latest AI misconception analysis with the teacher\'s verdicts.',
    params: obj({ assignment_id: AID }),
    async run(s, { assignment_id }) {
      const p = await api('GET', `/api/assignments/${assignment_id}/pulse`);
      p.students.forEach(st => s.names.add(st.id, st.name));
      const lab = id => s.names.label(id);
      const ins = p.insight;
      // the server's analysis uses its own S1.. labels: map them to ours
      const relabel = t => String(t || '').replace(/\bS(\d+)\b/g, (m, n) => (ins.labels && ins.labels['S' + n] ? lab(ins.labels['S' + n]) : 'another student'));
      return {
        project: p.assignment,
        students: p.students.map(st => ({ student: lab(st.id), status: st.status, reason: st.reason, runs: st.runs, code_versions: st.code_versions,
          last_run: st.last_at ? new Date(st.last_at * 1000).toISOString().slice(0, 16) : null, hints_used: st.hints, ...(st.bug ? { planted_bug: st.bug } : {}) })),
        tests: p.tests.map(t => ({ test: t.id + 1, public: t.public, failing: t.failing, tried: t.tried })),
        misconception_analysis: ins ? {
          made: new Date(ins.created_at * 1000).toISOString().slice(0, 16), new_runs_since: p.new_runs_since_insight,
          observations: ins.observations.map(relabel),
          groups: ins.groups.map(g => ({ title: relabel(g.title), concept: g.concept, summary: relabel(g.summary), students: g.students.map(lab),
            helpers: g.helpers.map(lab), questions: g.questions, options: g.options.map(relabel), teacher_verdict: g.verdict })),
        } : 'none yet - use analyze_misconceptions',
        ai_on_server: p.ai,
      };
    },
  },
  analyze_misconceptions: {
    kind: 'think', title: a => `Analysing shared misconceptions in project ${a.assignment_id}`,
    description: 'Run a fresh AI analysis on the server: diagnoses why each struggling student\'s latest run fails and groups students who share a misconception. Takes ~20 s. Use when there is no analysis or many new runs since the last one. Then call class_pulse to read it.',
    params: obj({ assignment_id: AID }),
    async run(s, { assignment_id }) {
      const { insight } = await api('POST', `/api/assignments/${assignment_id}/pulse/analyze`);
      return { done: true, groups: insight.groups.length, diagnosed_runs: insight.diagnosed, next: 'call class_pulse to read the groups' };
    },
  },
  student_detail: {
    kind: 'read', title: a => `Looking at ${a.student}'s work on project ${a.assignment_id}`,
    description: 'One student\'s attempt history on a project: every test run (time, score, whether the code changed), their latest code, the outputs of failing tests, and the AI hints they got with their rating. Use it to diagnose why a specific student is stuck.',
    params: obj({ assignment_id: AID, student: { type: 'string', description: 'The student label, e.g. Student_12.' } }),
    async run(s, { assignment_id, student }) {
      const id = Number(String(student).replace(/\D/g, ''));
      if (!id) throw new Error('Use a label like Student_12 (from overview or class_pulse).');
      const [hist, hints] = await Promise.all([api('GET', `/api/assignments/${assignment_id}/attempts?student=${id}`), api('GET', `/api/assignments/${assignment_id}/hints`)]);
      const runs = hist.attempts;
      let prev = null;
      const timeline = runs.map(r => { const changed = prev !== null && r.code_hash !== prev; prev = r.code_hash;
        return { at: new Date(r.created_at * 1000).toISOString().slice(11, 16), score: `${r.passed}/${r.total}`, all_tests: r.full_run, code_changed: changed }; });
      const last = runs[runs.length - 1];
      const latest = last ? await api('GET', `/api/attempts/${last.id}`) : null;
      return {
        student: s.names.label(id), project: hist.assignment.title, runs: runs.length, timeline: timeline.slice(-15),
        latest_code: latest ? String(latest.code || '').slice(0, 4000) : null,
        latest_failing_tests: latest ? latest.results.filter(r => !r.pass).map(r => ({ test: r.id + 1, output: r.output.slice(0, 300), error: r.error.slice(0, 300) })) : [],
        hints: hints.hints.filter(h => h.student_id === id).reverse().map(h => ({ level: LEVELS[h.level], hint: h.hint, experiment: h.experiment, helpful: h.helpful, score_then: `${h.passed}/${h.total}` })),
      };
    },
  },
  bug_hunt: {
    kind: 'read', title: a => `Reading the bug hunt of project ${a.assignment_id}`,
    description: 'For a Python bug-hunt project: the planted bugs (title, concept, what it teaches) and which student got which.',
    params: obj({ assignment_id: AID }),
    async run(s, { assignment_id }) {
      const b = await api('GET', `/api/assignments/${assignment_id}/bugs`);
      b.students.forEach(st => s.names.add(st.id, st.name));
      return { spread: b.spread, bugs: b.variants.map((v, i) => ({ bug: i + 1, title: v.title, concept: v.concept, teaches: v.explanation,
        students: b.students.filter(st => st.bug === i).map(st => s.names.label(st.id)) })) };
    },
  },
  set_hint_level: {
    kind: 'edit', needsPermission: true, title: a => `Set AI hints of project ${a.assignment_id} to "${LEVELS[a.level] || a.level}"`,
    description: 'Change the most help students can get from AI hints on a project: 0 off, 1 nudge (a question), 2 focus (concept + where to look + an experiment), 3 explain (concept on another example). The teacher is asked to confirm.',
    params: obj({ assignment_id: AID, level: { type: 'integer', enum: [0, 1, 2, 3] } }),
    async run(s, { assignment_id, level }) {
      await api('PUT', `/api/assignments/${assignment_id}`, { hint_level: level });
      return { done: true, hint_level: LEVELS[level] };
    },
  },
  save_note: {
    kind: 'other', title: () => 'Saving a note for later',
    description: 'Remember something for future sessions (a plan for next lesson, a student to check on, what worked). Use when the teacher asks to remember or plan. Use student labels.',
    params: obj({ note: { type: 'string' } }),
    async run(s, { note }) { return { saved: true, notes: addNote(s.names.show(note)) }; }, // stored on the teacher's machine, with names
  },
};

const toolSpecs = Object.entries(TOOLS).map(([name, t]) => ({ type: 'function', function: { name, description: t.description, parameters: t.params, strict: true } }));

function systemPrompt(s) {
  const notes = readNotes().slice(-20);
  return `You are SnapDojo's teaching assistant for a programming teacher, inside their IDE. Today is ${new Date().toISOString().slice(0, 10)}.
SnapDojo is their classroom: students solve projects (Snap! blocks, Logo, Python), run the teacher's tests, may get AI hints, and some projects are bug hunts (fix a planted bug).
Your job: help the teacher see their class and decide what to do. You make the teacher a better teacher - you do not decide for them.
- Ground every claim in tool results: numbers, statuses, code, outputs. Say when data is thin. Never invent students or numbers.
- Reason in steps: overview -> class_pulse -> student_detail for individuals; analyze_misconceptions when the analysis is missing or stale.
- Give a short read, then 2-3 options with trade-offs (e.g. a 5-minute recap, pairing a helper, raising the hint level, a new bug hunt). Let the teacher choose.
- When suggesting what to say to students, give questions that make them think, not the fix.
- Students appear as labels like Student_12. Always refer to them with exactly that label; the teacher sees their names.
- Changing settings (set_hint_level) asks the teacher to confirm; explain why before doing it, and only do it when asked or agreed.
- Be brief: the teacher is often between lessons. Use short paragraphs or bullets, no tables.
${notes.length ? `\nTeacher's saved notes (oldest first):\n${notes.map(n => `- ${n.at}: ${s.names.hide(n.text)}`).join('\n')}` : ''}`;
}

// ---------------------------------------------------------------- OpenAI
async function chat(messages, signal) {
  const key = cfg('OPENAI_API_KEY');
  if (!key) throw new Error('Set OPENAI_API_KEY (env or ~/.snapdojo/agent.json).');
  const r = await fetch(`${OPENAI_URL}/chat/completions`, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: OPENAI_MODEL, temperature: 0.3, messages, tools: toolSpecs, parallel_tool_calls: false }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`AI request failed (${r.status}): ${body.error?.message || 'unknown error'}`);
  return body.choices?.[0];
}

// ---------------------------------------------------------------- sessions
const sessions = new Map();
let sessionSeq = 0;

async function prompt(s, blocks) {
  s.abort = new AbortController();
  s.cancelled = false;
  const text = blocks.map(b => (b.type === 'text' ? b.text : b.type === 'resource' && b.resource?.text ? `\n[${b.resource.uri}]\n${b.resource.text}` : '')).join('\n').trim();
  if (!s.started) {
    // learn the class roster first, so names in the very first question are hidden too
    try { await TOOLS.overview.run(s); } catch (e) { log('roster:', e.message); }
    s.started = true;
  }
  s.messages[0] = { role: 'system', content: systemPrompt(s) };
  s.messages.push({ role: 'user', content: s.names.hide(text) });
  const say = t => update(s.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: s.names.show(t) } });
  for (let step = 0; step < MAX_STEPS; step++) {
    if (s.cancelled) return 'cancelled';
    let choice;
    try { choice = await chat(s.messages, s.abort.signal); }
    catch (e) { if (s.cancelled) return 'cancelled'; say(`⚠️ ${e.message}`); return 'end_turn'; }
    const msg = choice.message;
    s.messages.push({ role: 'assistant', content: msg.content || null, ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}) });
    if (!msg.tool_calls || !msg.tool_calls.length) {
      if (msg.content) say(msg.content);
      return choice.finish_reason === 'length' ? 'max_tokens' : 'end_turn';
    }
    if (msg.content) say(msg.content + '\n\n');
    for (const call of msg.tool_calls) {
      if (s.cancelled) { s.messages.push({ role: 'tool', tool_call_id: call.id, content: 'cancelled' }); continue; }
      s.messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(await runTool(s, call)) });
    }
  }
  say('\n\n(I stopped after too many steps. Ask me to continue if needed.)');
  return 'max_turn_requests';
}

async function runTool(s, call) {
  const tool = TOOLS[call.function.name];
  let args = {};
  try { args = JSON.parse(call.function.arguments || '{}'); } catch (_) {}
  const toolCallId = `${s.id}-${call.id}`;
  if (!tool) return { error: `Unknown tool ${call.function.name}` };
  const title = s.names.show(tool.title(args));
  update(s.id, { sessionUpdate: 'tool_call', toolCallId, title, kind: tool.kind, status: 'pending', rawInput: args });
  if (tool.needsPermission) {
    let outcome;
    try {
      outcome = (await request('session/request_permission', { sessionId: s.id,
        toolCall: { toolCallId, title, kind: tool.kind, status: 'pending', rawInput: args },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Don\'t change it', kind: 'reject_once' }] })).outcome;
    } catch (e) { outcome = { outcome: 'cancelled' }; }
    if (!outcome || outcome.outcome !== 'selected' || outcome.optionId !== 'allow') {
      update(s.id, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', content: [text('The teacher declined this change.')] });
      return { declined: true, note: 'The teacher declined. Do not retry; ask what they prefer.' };
    }
  }
  update(s.id, { sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });
  try {
    const result = await tool.run(s, args);
    update(s.id, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [text(summary(call.function.name, result, s))] });
    return result;
  } catch (e) {
    update(s.id, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', content: [text(e.message)] });
    return { error: e.message };
  }
}
const text = t => ({ type: 'content', content: { type: 'text', text: t } });
// one line the teacher sees under each tool call
function summary(name, r, s) {
  switch (name) {
    case 'overview': return r.classes.map(c => `${c.class}: ${c.students.length} students, ${c.projects.length} projects`).join(' · ') || 'No classes yet';
    case 'class_pulse': {
      const n = k => r.students.filter(x => x.status === k).length;
      return `${n('stuck')} stuck · ${n('working')} working · ${n('solved')} solved · ${n('not_started')} not started`;
    }
    case 'analyze_misconceptions': return `${r.groups} group(s) from ${r.diagnosed_runs} diagnosed run(s)`;
    case 'student_detail': return s.names.show(`${r.student}: ${r.runs} runs, ${r.hints.length} hints`);
    case 'bug_hunt': return `${r.bugs.length} planted bug(s)`;
    case 'set_hint_level': return `Hints now: ${r.hint_level}`;
    case 'save_note': return 'Saved';
    default: return 'Done';
  }
}

// ---------------------------------------------------------------- dispatch
const handlers = {
  initialize: () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: true } },
    authMethods: [],
    agentInfo: { name: 'snapdojo-teacher', title: 'SnapDojo Teacher', version: VERSION },
  }),
  authenticate: () => ({}),
  'session/new': () => {
    const id = `snapdojo-${process.pid}-${++sessionSeq}`;
    sessions.set(id, { id, names: new Names(), messages: [{ role: 'system', content: '' }], started: false });
    return { sessionId: id };
  },
  'session/prompt': async p => {
    const s = sessions.get(p.sessionId);
    if (!s) throw Object.assign(new Error('Unknown session'), { code: -32602 });
    if (s.busy) throw Object.assign(new Error('A prompt is already running in this session'), { code: -32600 });
    s.busy = true;
    try { return { stopReason: await prompt(s, p.prompt || []) }; } finally { s.busy = false; }
  },
};
const notificationHandlers = {
  'session/cancel': p => { const s = sessions.get(p.sessionId); if (s) { s.cancelled = true; s.abort?.abort(); } },
};

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch (_) { return send({ id: null, error: { code: -32700, message: 'Parse error' } }); }
  if (msg.method === undefined && msg.id !== undefined) { // a response to one of our requests
    const p = pending.get(msg.id);
    if (p) { pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); }
    return;
  }
  if (msg.id === undefined) { const h = notificationHandlers[msg.method]; if (h) try { h(msg.params || {}); } catch (e) { log(e.message); } return; }
  const h = handlers[msg.method];
  if (!h) return send({ id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
  try { send({ id: msg.id, result: await h(msg.params || {}) }); }
  catch (e) { log(msg.method, e.message); send({ id: msg.id, error: { code: e.code || -32603, message: e.message } }); }
});
rl.on('close', () => process.exit(0));
log(`ready (SnapDojo ${SNAPDOJO_URL}, model ${OPENAI_MODEL})`);
