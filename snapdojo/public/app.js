/* SnapDojo — single page app (vanilla JS, hash routing) */
'use strict';

const $app = document.getElementById('app');
const state = { user: null };
let cleanup = null; // called before the next route renders

// ---------------- helpers ----------------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const avatar = (seed, size) => window.avatarHTML(seed, size);
const ago = ts => {
  const s = Math.floor(Date.now() / 1000) - ts;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts * 1000).toLocaleDateString();
};
const ptsClass = p => (p > 0 ? '' : p < 0 ? 'neg' : 'zero');
const signed = n => (n > 0 ? `+${n}` : `${n}`);
const STATUS = { draft: 'In progress', submitted: 'Turned in', reviewed: 'Reviewed' };
const MODES = {
  game: { icon: '🎮', label: 'Game mode', desc: 'Classic Snap! with stage, sprites, motion, looks and sound.' },
  logo: { icon: '🐢', label: 'Logo mode', desc: 'Real Logo (jslogo): type commands like REPEAT 4 [FD 100 RT 90] or write a program with TO … END and draw with the turtle.' },
  terminal: { icon: '💻', label: 'Terminal mode', desc: 'Blocks that read like real code: print, input, variables, loops — output goes to a text console, with a Python-style code view.' },
  python: { icon: '🐍', label: 'Python mode', desc: 'Real Python text programs (print / input). Students run, test and turn in from the browser, or from PyCharm with the AulaHack plugin.' },
};
const modeOf = a => MODES[a && a.mode] ? a.mode : 'game';
const modePill = a => `<span class="pill mode-${modeOf(a)}">${MODES[modeOf(a)].icon} ${({ game: 'Game', terminal: 'Terminal', logo: 'Logo', python: 'Python' })[modeOf(a)]}</span>`;
const editorName = a => ({ logo: 'Logo', python: 'Python' })[modeOf(a)] || 'Snap!';
const hasTests = mode => mode === 'terminal' || mode === 'python';
const HINT_LEVELS = { 0: ['Off', 'No hints'], 1: ['Nudge', 'A question that points their attention'],
  2: ['Focus', 'Names the concept and where to look, plus an experiment'], 3: ['Explain', 'Explains the concept on a different example'] };
// Palette shades that all keep white text readable on the class band.
// Classes saved with an earlier theme colour are shown with the matching new one.
const OLD_COLORS = { '#1d7a5f': '#8a24b8', '#165c48': '#a82567', '#0b3027': '#24132e', '#4f6f65': '#1f5f9e', '#6b6444': '#2b7a12', '#8a5e17': '#5b2a74' };
const classColor = c => OLD_COLORS[c] || c;
const CLASS_COLORS = ['#8a24b8', '#a82567', '#24132e', '#1f5f9e', '#2b7a12', '#5b2a74'];

async function api(method, url, body) {
  const res = await fetch(url, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth')) { state.user = null; go('#/login'); }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function toast(msg, ms = 2200) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

function modal(html, onMount) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  bg.addEventListener('mousedown', e => { if (e.target === bg) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(bg);
  $$('[data-close]', bg).forEach(b => b.addEventListener('click', close));
  if (onMount) onMount($('.modal', bg), close);
  const first = $('input, textarea', bg); if (first) first.focus();
  return close;
}

let audioCtx;
function chime(positive) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const notes = positive ? [523.25, 659.25, 783.99, 1046.5] : [311.13, 233.08];
    notes.forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = positive ? 'triangle' : 'sine'; o.frequency.value = f;
      const t = audioCtx.currentTime + i * (positive ? 0.08 : 0.16);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.connect(g).connect(audioCtx.destination); o.start(t); o.stop(t + 0.4);
    });
  } catch (_) { /* audio is optional */ }
}

function burst(icon, pts, label) {
  const b = document.createElement('div');
  b.className = 'burst';
  b.innerHTML = `<div class="inner ${pts < 0 ? 'neg' : ''}"><div class="emoji">${esc(icon)}</div><div class="num">${signed(pts)}</div><div><b>${esc(label)}</b></div></div>`;
  document.body.appendChild(b);
  chime(pts >= 0);
  setTimeout(() => b.remove(), 1500);
}

function formError(root, msg) { const e = $('.error', root); if (e) e.textContent = msg || ''; }

function readFileAsText(file) {
  return new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = bad; r.readAsText(file); });
}

// ---------------- Snap! embedding ----------------
// Snap! runs in a same-origin iframe (/embed.html); we drive its IDE directly.
function mountSnap(container, mode = 'game') {
  if (mode === 'logo') return mountLogo(container);
  if (mode === 'python') return mountPython(container);
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.src = mode === 'game' ? '/embed.html' : `/embed.html?mode=${encodeURIComponent(mode)}`;
    frame.title = 'Snap! editor';
    frame.allow = 'microphone; camera; fullscreen';
    const timer = setTimeout(() => reject(new Error('Snap! took too long to start')), 30000);
    const onMsg = e => {
      if (e.source !== frame.contentWindow || !e.data || e.data.type !== 'snap-ready') return;
      window.removeEventListener('message', onMsg); clearTimeout(timer);
      const w = frame.contentWindow, ide = w.snapIDE;
      resolve({
        frame, ide,
        load(xml, name) {
          if (xml) ide.loadProjectXML(xml);
          else { ide.newProject(); if (name) ide.setProjectName(name); }
          // mark as clean once Snap! has finished opening the project
          setTimeout(() => ide.resetUnsavedChanges(), 800);
        },
        xml: () => ide.getProjectXML(),
        thumbnail() {
          try {
            const term = w.SnapTerminal && w.SnapTerminal.active && w.SnapTerminal.thumbnail(320, 240);
            if (term) return term;
            return ide.stage.thumbnail(new w.Point(320, 240)).toDataURL('image/png');
          } catch (_) { return null; }
        },
        // readable code for the attempt history (terminal mode only)
        code: () => (w.SnapTerminal && w.SnapTerminal.active && w.SnapTerminal.codeText()) || null,
        dirty: () => ide.unsavedChanges(),
        clean: () => ide.resetUnsavedChanges(),
        // terminal mode: show the 🧪 Tests tab (check(results) -> [{id, pass}]; omit it to compare locally)
        setTests(tests, check, teacher) { if (w.SnapTerminal && w.SnapTerminal.active && w.SnapDojoMode === 'terminal') w.SnapTerminal.setTests(tests, check, teacher); },
        stop: () => { try { ide.stop(); } catch (_) {} },
        focus: () => frame.focus(),
      });
    };
    window.addEventListener('message', onMsg);
    container.appendChild(frame);
  });
}

// Logo mode runs the real jslogo interpreter in /logo.html (same-origin iframe).
// It exposes the same interface as mountSnap; the "xml" is the Logo program text.
function mountLogo(container) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.src = '/logo.html';
    frame.title = 'Logo editor';
    const timer = setTimeout(() => reject(new Error('Logo took too long to start')), 30000);
    const onMsg = e => {
      if (e.source !== frame.contentWindow || !e.data || e.data.type !== 'logo-ready') return;
      window.removeEventListener('message', onMsg); clearTimeout(timer);
      const L = frame.contentWindow.SnapDojoLogo;
      resolve({
        frame,
        load: text => L.load(text || ''),
        xml: () => L.text(),
        thumbnail: () => { try { return L.thumbnail(320, 240); } catch (_) { return null; } },
        dirty: () => L.dirty(),
        clean: () => L.clean(),
        setTests() {}, // Logo mode has no tests
        stop: () => { try { L.stop(); } catch (_) {} },
        focus: () => { frame.focus(); L.focus(); },
      });
    };
    window.addEventListener('message', onMsg);
    container.appendChild(frame);
  });
}

// Python mode: a plain code editor. Students can also run their program and the tests right here (py-run.js),
// or work in PyCharm with the AulaHack plugin. Teachers write starters and read submissions in it; they get no
// run buttons, so student code never runs with a teacher's session. Same interface as mountSnap.
function mountPython(container) {
  const wrap = document.createElement('div');
  wrap.className = 'py-host';
  wrap.innerHTML = `<div class="py-note">🐍 Students can run and test this project in the browser, or in <b>PyCharm</b> with the <b>AulaHack</b> plugin
      (tool window → server URL + their login code).</div>
    <textarea class="py-code" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
    <div class="py-console hidden">
      <div class="py-bar"><button type="button" class="sm" data-py="run">▶ Run</button>
        <button type="button" class="sm good" data-py="test">🧪 Run tests</button>
        <button type="button" class="sm ghost" data-py="stop" disabled>■ Stop</button><span class="small muted py-status" role="status"></span></div>
      <div class="py-io">
        <label>Program input <span class="muted">(one line per input())</span><textarea class="py-input" rows="4" spellcheck="false"></textarea></label>
        <div>Output<pre class="py-output" aria-live="polite"></pre></div>
      </div>
    </div>
    <div class="py-tests hidden"></div>`;
  container.appendChild(wrap);
  const ta = $('.py-code', wrap);
  let saved = '';
  ta.addEventListener('keydown', e => { // Tab inserts 4 spaces like an IDE
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const { selectionStart: a, selectionEnd: b } = ta;
    ta.setRangeText('    ', a, b, 'end');
  });
  const lineCount = () => ta.value.split('\n').length;

  function renderTests(tests, results = {}) {
    const box = $('.py-tests', wrap);
    box.classList.toggle('hidden', !tests.length);
    const passed = Object.values(results).filter(r => r.pass).length;
    box.innerHTML = `<b>🧪 ${tests.length} test${tests.length > 1 ? 's' : ''}${Object.keys(results).length ? ` · ${passed} passed` : ''}</b>` + tests.map((t, i) => {
      const r = results[t.id ?? i];
      return `<details ${r && !r.pass ? 'open' : ''}><summary>${r ? (r.pass ? '✅ ' : '❌ ') : ''}Test ${i + 1} ${t.public ? '(public)' : '(hidden)'}</summary>
        <div class="small muted">Input</div><pre>${esc(t.input) || '<i>(none)</i>'}</pre>
        ${'expected' in t ? `<div class="small muted">Expected output</div><pre>${esc(t.expected)}</pre>` : ''}
        ${r ? `<div class="small muted">Your output</div><pre>${esc(r.output) || '<i>(nothing)</i>'}</pre>` : ''}
        ${r && r.error ? `<pre class="py-error">${esc(r.error)}</pre>` : ''}</details>`;
    }).join('');
  }

  function enableRunning(tests, check) {
    $('.py-console', wrap).classList.remove('hidden');
    $('.py-note', wrap).innerHTML = '🐍 Run your program and its tests here, or open this project in <b>PyCharm</b> with the <b>AulaHack</b> plugin.';
    const btn = name => $(`[data-py=${name}]`, wrap);
    const status = $('.py-status', wrap), out = $('.py-output', wrap);
    btn('test').classList.toggle('hidden', !tests.length);
    // the code is locked while it runs, so what gets saved and recorded is what was tested
    async function busy(job) {
      btn('run').disabled = btn('test').disabled = true; btn('stop').disabled = false; ta.readOnly = true;
      try {
        status.textContent = 'Loading Python…';
        await window.pyRunner.load();
        status.textContent = 'Running…';
        await job();
        status.textContent = '';
      } catch (e) { status.textContent = e.message; }
      finally { btn('run').disabled = btn('test').disabled = false; btn('stop').disabled = true; ta.readOnly = false; }
    }
    btn('run').onclick = () => busy(async () => {
      out.textContent = '';
      const r = await window.pyRunner.run(ta.value, $('.py-input', wrap).value, true);
      out.textContent = r.output;
      if (r.error) { const err = document.createElement('span'); err.className = 'py-error'; err.textContent = r.error; out.append(err); }
    });
    btn('test').onclick = () => busy(async () => {
      renderTests(tests);
      const code = ta.value, runs = [];
      for (const [i, t] of tests.entries()) {
        status.textContent = `Running test ${i + 1} of ${tests.length}…`;
        runs.push({ id: t.id ?? i, ...await window.pyRunner.run(code, t.input || '') });
      }
      status.textContent = 'Checking…';
      const verdicts = await check(runs); // the server judges: hidden expected outputs never reach the browser
      renderTests(tests, Object.fromEntries(verdicts.map(v => [v.id, { ...runs.find(r => r.id === v.id), pass: v.pass }])));
    });
    btn('stop').onclick = () => window.pyRunner.stop();
  }
  return Promise.resolve({
    frame: wrap,
    load(text) { ta.value = text || '# Write your Python program here\n'; saved = ta.value; },
    xml: () => ta.value,
    thumbnail() { // a small picture of the code, for galleries and the class story
      try {
        const c = document.createElement('canvas'); c.width = 320; c.height = 240;
        const g = c.getContext('2d');
        g.fillStyle = '#24132e'; g.fillRect(0, 0, 320, 240);
        g.font = '11px ui-monospace, Menlo, Consolas, monospace';
        ta.value.split('\n').slice(0, 17).forEach((l, i) => {
          g.fillStyle = /^\s*#/.test(l) ? '#7fbcf9' : '#ffffff';
          g.fillText(l.replace(/\t/g, '    ').slice(0, 52), 10, 18 + i * 13);
        });
        return c.toDataURL('image/png');
      } catch (_) { return null; }
    },
    dirty: () => ta.value !== saved,
    clean: () => { saved = ta.value; },
    // check(results) -> [{id, pass}] is only given to students: it turns the run buttons on
    setTests(tests, check, teacher) {
      tests = tests || [];
      if (check && !teacher) enableRunning(tests, check);
      renderTests(tests);
    },
    stop: () => window.pyRunner.stop(),
    focus: () => ta.focus(),
    lines: lineCount,
  });
}

// ---------------- layout ----------------
function topbar(crumbs = []) {
  const u = state.user;
  return `<div class="topbar">
    <a class="logo" href="#/"><span class="mark">🧩</span>AulaHack</a>
    <div class="crumbs">${crumbs.map(c => `<span>›</span>${c.href ? `<a href="${c.href}">${esc(c.label)}</a>` : `<span>${esc(c.label)}</span>`}`).join('')}</div>
    <div class="spacer"></div>
    ${u ? `<div class="me"><button type="button" class="avatar-btn" id="me-avatar" title="Customise your character" aria-label="Customise your character">${avatar(u.avatar, 32)}</button><span>${esc(u.name)}</span>
      <span class="pill">${u.role === 'teacher' ? 'Teacher' : 'Student'}</span></div>
      <button class="ghost sm" id="logout">Log out</button>` : ''}
  </div>`;
}
function page(crumbs, inner, full = false) {
  $app.innerHTML = topbar(crumbs) + `<main class="${full ? 'full' : ''}">${inner}</main>`;
  const av = $('#me-avatar');
  if (av) av.onclick = characterMaker;
  const lo = $('#logout');
  if (lo) lo.onclick = async () => { await api('POST', '/api/auth/logout'); state.user = null; go('#/login'); };
}
const loading = () => page([], '<div class="empty"><div class="big">⏳</div>Loading…</div>');

// ---------------- character maker ----------------
function characterMaker() {
  const { PARTS, parse, serialize } = window.avatarMaker;
  const cfg = parse(state.user.avatar);
  modal(`<header><h2 class="grow">Make your character</h2><button class="ghost sm" data-close aria-label="Close">✕</button></header>
    <div class="maker">
      <div class="maker-side"><div id="maker-preview"></div><button type="button" class="ghost sm" id="maker-random">🎲 Surprise me</button></div>
      <div id="maker-parts"></div>
    </div>
    <div class="error"></div>
    <div class="row end maker-foot"><button type="button" class="ghost" data-close>Cancel</button><button type="button" id="maker-save">Save</button></div>`, (m, close) => {
    const paint = () => {
      $('#maker-preview', m).innerHTML = avatar(serialize(cfg), 150);
      $('#maker-parts', m).innerHTML = PARTS.map(part => `<fieldset><legend>${part.label}</legend><div class="maker-options">${part.options.map((name, i) => {
        const swatch = part.swatches && part.swatches[i];
        return `<button type="button" class="${swatch ? 'swatch' : 'maker-opt'} ${cfg[part.key] === i ? 'on' : ''}" aria-pressed="${cfg[part.key] === i}"
          data-part="${part.key}" data-i="${i}" title="${name}" aria-label="${part.label}: ${name}" ${swatch ? `style="background:${swatch}"` : ''}>
          ${swatch ? '' : part.swatches ? '∅' : avatar(serialize({ ...cfg, [part.key]: i }), 46)}</button>`;
      }).join('')}</div></fieldset>`).join('');
    };
    // one delegated handler: the options are redrawn after every choice so their previews stay current
    $('#maker-parts', m).onclick = e => {
      const b = e.target.closest('[data-part]');
      if (!b) return;
      const { part, i } = b.dataset;
      cfg[part] = Number(i); paint();
      $(`[data-part="${part}"][data-i="${i}"]`, m).focus({ preventScroll: true });
    };
    $('#maker-random', m).onclick = () => { PARTS.forEach(p => { cfg[p.key] = Math.floor(Math.random() * p.options.length); }); paint(); };
    $('#maker-save', m).onclick = async () => {
      try {
        state.user.avatar = (await api('POST', '/api/me/avatar', { avatar: serialize(cfg) })).avatar;
        close(); toast('Looking good! ✨');
        // never reload an open editor: only swap the picture in the top bar there
        if ($('.editor')) $('#me-avatar').innerHTML = avatar(state.user.avatar, 32); else route();
      } catch (e) { formError(m, e.message); }
    };
    paint();
  });
}

// ---------------- router ----------------
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }

async function route() {
  if (cleanup) { const c = cleanup; cleanup = null; try { await c(); } catch (_) {} }
  const parts = (location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean);
  if (!state.user && parts[0] !== 'login') return go('#/login');
  try {
    switch (parts[0]) {
      case 'login': return state.user ? go('#/') : viewLogin();
      case undefined: return viewHome();
      case 'class': return viewClass(Number(parts[1]), parts[2]);
      case 'assignment': return viewAssignment(Number(parts[1]));
      case 'work': return viewWork(Number(parts[1]));
      case 'starter': return viewStarter(Number(parts[1]));
      case 'review': return viewReview(Number(parts[1]));
      case 'pulse': return viewPulse(Number(parts[1]));
      case 'bugs': return viewBugs(Number(parts[1]));
      case 'shared': return viewShared(Number(parts[1]));
      default: return go('#/');
    }
  } catch (e) {
    page([], `<div class="empty"><div class="big">😵</div><h2>Something went wrong</h2><p>${esc(e.message)}</p><a class="btn" href="#/">Go home</a></div>`);
  }
}
window.addEventListener('hashchange', route);

// ---------------- login ----------------
function viewLogin() {
  $app.innerHTML = `<div class="auth-wrap"><div class="auth">
    <div class="logo"><span class="mark">🧩</span>AulaHack</div>
    <p class="muted" style="text-align:center;margin:0">Build with blocks, earn points, grow together.</p>
    <div class="card" style="margin-top:18px">
      <div class="tabs">
        <button data-tab="student" class="on">I'm a student</button>
        <button data-tab="login">Teacher login</button>
        <button data-tab="register">New teacher</button>
      </div>
      <form data-form="student">
        <label for="code">Your class code</label>
        <input id="code" class="code-input" maxlength="6" autocomplete="off" placeholder="ABC123">
        <p class="small muted">Your teacher gives you a 6-letter code.</p>
        <button style="width:100%;justify-content:center">Let's code! 🚀</button>
      </form>
      <form data-form="login" class="hidden">
        <label>Email</label><input name="email" type="email" autocomplete="email">
        <label>Password</label><input name="password" type="password" autocomplete="current-password">
        <button style="width:100%;justify-content:center;margin-top:16px">Log in</button>
      </form>
      <form data-form="register" class="hidden">
        <label>Your name</label><input name="name" placeholder="Ms. Garcia">
        <label>Email</label><input name="email" type="email" autocomplete="email">
        <label>Password</label><input name="password" type="password" autocomplete="new-password" placeholder="At least 6 characters">
        <button style="width:100%;justify-content:center;margin-top:16px">Create teacher account</button>
      </form>
      <div class="error"></div>
    </div>
  </div></div>`;
  const root = $app;
  $$('.tabs button', root).forEach(b => b.onclick = () => {
    $$('.tabs button', root).forEach(x => x.classList.toggle('on', x === b));
    $$('form', root).forEach(f => f.classList.toggle('hidden', f.dataset.form !== b.dataset.tab));
    formError(root); const i = $(`form[data-form="${b.dataset.tab}"] input`, root); if (i) i.focus();
  });
  const done = data => { state.user = data.user; go('#/'); };
  const submit = (name, fn) => $(`form[data-form="${name}"]`, root).onsubmit = async e => {
    e.preventDefault(); formError(root);
    try { done(await fn(Object.fromEntries(new FormData(e.target)))); } catch (err) { formError(root, err.message); }
  };
  submit('student', () => api('POST', '/api/auth/student', { code: $('#code').value }));
  submit('login', d => api('POST', '/api/auth/login', d));
  submit('register', d => api('POST', '/api/auth/register', d));
  $('#code').focus();
}

// ---------------- home ----------------
async function viewHome() {
  loading();
  const { classes } = await api('GET', '/api/classes');
  const u = state.user;
  if (u.role === 'teacher') {
    page([], `
      <div class="row" style="margin-bottom:18px"><h1 class="grow">Your classes</h1>
        <button id="new-class">＋ New class</button></div>
      <div class="grid classes">
        ${classes.map(c => `<div class="card class-card" data-id="${c.id}">
          <div class="band" style="background:${esc(classColor(c.color))}">${esc(c.name)}</div>
          <div class="body muted"><b>${c.student_count}</b> students · <b>${c.assignment_count}</b> projects</div></div>`).join('')}
        <div class="card class-card new" id="new-class-2">＋ Create a class</div>
      </div>
      ${classes.length ? '' : `<div class="empty"><div class="big">👋</div><p>Welcome! Create your first class to get started.</p></div>`}`);
    $$('.class-card[data-id]').forEach(c => c.onclick = () => go(`#/class/${c.dataset.id}`));
    $('#new-class').onclick = $('#new-class-2').onclick = newClassModal;
  } else {
    page([], `
      <div class="card row" style="margin-bottom:20px;gap:20px">
        <div id="my-avatar" title="Customise your character" style="cursor:pointer">${avatar(u.avatar, 96)}</div>
        <div class="grow"><h1>Hi, ${esc(u.name)}! 👋</h1><p class="muted" style="margin:0">Click your monster to customise it.</p></div>
      </div>
      <h2>Your classes</h2>
      <div class="grid classes">
        ${classes.map(c => `<div class="card class-card" data-id="${c.id}">
          <div class="band" style="background:${esc(classColor(c.color))}">${esc(c.name)}</div>
          <div class="body row"><span class="muted grow">with ${esc(c.teacher_name)}</span>
            <span class="pill" style="background:var(--good);color:var(--ink);font-size:1rem">⭐ ${c.my_points}</span></div></div>`).join('')}
      </div>
      ${classes.length ? '' : `<div class="empty"><div class="big">🧐</div><p>You're not in any class yet.</p></div>`}`);
    $$('.class-card[data-id]').forEach(c => c.onclick = () => go(`#/class/${c.dataset.id}`));
    if (classes.length === 1 && !sessionStorage.sdVisitedHome) { sessionStorage.sdVisitedHome = 1; return go(`#/class/${classes[0].id}`); }
    $('#my-avatar').onclick = characterMaker;
  }
}

function newClassModal() {
  modal(`<header><h2>New class</h2><button class="ghost sm" data-close>✕</button></header>
    <form><label>Class name</label><input name="name" placeholder="5th grade · Coding club">
    <label>Color</label><div class="swatches">${CLASS_COLORS.map((c, i) => `<button type="button" class="swatch ${i ? '' : 'on'}" data-c="${c}" style="background:${c}"></button>`).join('')}</div>
    <div class="error"></div><div class="row end"><button>Create class</button></div></form>`, (m, close) => {
    let color = CLASS_COLORS[0];
    $$('.swatch', m).forEach(s => s.onclick = () => { color = s.dataset.c; $$('.swatch', m).forEach(x => x.classList.toggle('on', x === s)); });
    $('form', m).onsubmit = async e => {
      e.preventDefault();
      try { const r = await api('POST', '/api/classes', { name: e.target.name.value, color }); close(); go(`#/class/${r.id}/students`); }
      catch (err) { formError(m, err.message); }
    };
  });
}

// ---------------- class ----------------
async function viewClass(id, tab) {
  const data = await api('GET', `/api/classes/${id}`);
  const isTeacher = state.user.role === 'teacher';
  const tabs = isTeacher
    ? [['students', '🧑‍🎓 Students'], ['projects', '🧩 Projects'], ['story', '📣 Class story'], ['codes', '🔑 Student logins'], ['settings', '⚙️ Settings']]
    : [['projects', '🧩 Projects'], ['story', '📣 Class story'], ['points', '⭐ My points'], ['classmates', '👫 Classmates']];
  tab = tabs.some(t => t[0] === tab) ? tab : tabs[0][0];
  const c = data.class;
  const total = data.students.reduce((s, x) => s + x.points, 0);
  const me = !isTeacher && data.students.find(s => s.id === state.user.id);
  const toReview = data.assignments.reduce((s, a) => s + a.to_review, 0);
  page([{ label: c.name }], `
    <div class="class-head" style="background:${esc(classColor(c.color))}">
      <div class="grow"><h1>${esc(c.name)}</h1><div style="opacity:.85">with ${esc(data.teacher.name)}</div></div>
      <div class="stats">
        ${isTeacher
          ? `<div><b>${data.students.length}</b>students</div><div><b>${total}</b>class points</div><div><b>${toReview}</b>to review</div>`
          : `<div><b>⭐ ${me ? me.points : 0}</b>my points</div><div><b>${data.assignments.filter(a => !a.my_status || a.my_status === 'draft').length}</b>to do</div>`}
      </div>
    </div>
    <nav class="navtabs">${tabs.map(([k, l]) => `<a href="#/class/${id}/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav>
    <section id="tab"></section>`);
  const root = $('#tab');
  ({ students: tabStudents, projects: tabProjects, story: tabStory, codes: tabCodes, settings: tabSettings, points: tabMyPoints, classmates: tabClassmates })[tab](root, data);
}

function tabStudents(root, data) {
  const id = data.class.id;
  let selecting = false;
  const selected = new Set();
  root.innerHTML = `
    <div class="toolbar">
      <button id="add-students">＋ Add students</button>
      <button class="ghost" id="select-mode">☑️ Select multiple</button>
      <button class="ghost" id="random">🎲 Random student</button>
      <button class="ghost" id="history">📜 Recent points</button>
      <div class="grow"></div>
      <button id="award-selected" class="good hidden">Give points to selected</button>
    </div>
    ${data.students.length ? '' : `<div class="empty"><div class="big">🐣</div><p>No students yet — add some to start awarding points!</p></div>`}
    <div class="grid students">
      ${data.students.length ? `<div class="student whole" id="whole"><div class="big">🏫</div><div class="name">Whole class</div></div>` : ''}
      ${data.students.map(s => `<div class="student" data-id="${s.id}">
        <span class="pts ${ptsClass(s.points)}">${s.points}</span>
        ${avatar(s.avatar, 72)}<div class="name">${esc(s.name)}</div></div>`).join('')}
    </div>`;
  const awardBtn = $('#award-selected', root);
  const refreshSel = () => {
    $$('.student[data-id]', root).forEach(t => t.classList.toggle('selected', selected.has(Number(t.dataset.id))));
    awardBtn.classList.toggle('hidden', !selecting || !selected.size);
    awardBtn.textContent = `Give points to ${selected.size} selected`;
  };
  $$('.student[data-id]', root).forEach(t => t.onclick = () => {
    const sid = Number(t.dataset.id);
    if (selecting) { selected.has(sid) ? selected.delete(sid) : selected.add(sid); refreshSel(); }
    else awardModal(data, [sid]);
  });
  const whole = $('#whole', root);
  if (whole) whole.onclick = () => awardModal(data, data.students.map(s => s.id));
  $('#select-mode', root).onclick = e => {
    selecting = !selecting; selected.clear();
    e.target.textContent = selecting ? '✖ Cancel selection' : '☑️ Select multiple';
    refreshSel();
  };
  awardBtn.onclick = () => awardModal(data, [...selected]);
  $('#add-students', root).onclick = () => addStudentsModal(id);
  $('#random', root).onclick = () => randomPicker(data);
  $('#history', root).onclick = () => historyModal(id, null, 'Recent points');
}

function awardModal(data, ids) {
  const id = data.class.id;
  const single = ids.length === 1 ? data.students.find(s => s.id === ids[0]) : null;
  const pos = data.behaviors.filter(b => b.points > 0), neg = data.behaviors.filter(b => b.points <= 0);
  const grid = list => `<div class="behaviors">${list.map(b => `<button class="behavior ${b.points <= 0 ? 'neg' : ''}" data-b="${b.id}">
      <span class="icon">${esc(b.icon)}</span><span>${esc(b.name)}</span><span class="val">${signed(b.points)}</span></button>`).join('')}</div>`;
  modal(`<header>${single ? avatar(single.avatar, 54) : '<span style="font-size:2.4rem">🏫</span>'}
      <h2>${single ? esc(single.name) : ids.length === data.students.length ? 'Whole class' : `${ids.length} students`}
        ${single ? `<div class="small muted">⭐ ${single.points} points</div>` : ''}</h2>
      <button class="ghost sm" data-close>✕</button></header>
    <div class="seg"><button class="good" data-seg="pos">Positive</button><button class="ghost" data-seg="neg">Needs work</button></div>
    <div data-pane="pos">${grid(pos)}</div><div data-pane="neg" class="hidden">${grid(neg)}</div>
    ${single ? `<div class="row" style="margin-top:16px"><button class="ghost sm" id="hist">📜 History</button><button class="ghost sm" id="edit">✏️ Edit student</button></div>` : ''}`,
  (m, close) => {
    $$('[data-seg]', m).forEach(b => b.onclick = () => {
      $$('[data-seg]', m).forEach(x => { x.className = x === b ? (b.dataset.seg === 'pos' ? 'good' : 'bad') : 'ghost'; });
      $$('[data-pane]', m).forEach(p => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.seg));
    });
    $$('[data-b]', m).forEach(btn => btn.onclick = async () => {
      try {
        const r = await api('POST', `/api/classes/${id}/points`, { behaviorId: Number(btn.dataset.b), studentIds: ids });
        close(); burst(r.behavior.icon, r.behavior.points, r.behavior.name);
        setTimeout(() => viewClass(id, 'students'), 350);
      } catch (e) { toast(e.message); }
    });
    if (single) {
      $('#hist', m).onclick = () => { close(); historyModal(id, single.id, `${single.name}'s points`); };
      $('#edit', m).onclick = () => { close(); editStudentModal(id, single); };
    }
  });
}

async function historyModal(classId, studentId, title) {
  const { points } = await api('GET', `/api/classes/${classId}/points${studentId ? `?student=${studentId}` : ''}`);
  const isTeacher = state.user.role === 'teacher';
  modal(`<header><h2>${esc(title)}</h2><button class="ghost sm" data-close>✕</button></header>
    ${historyList(points, !studentId, isTeacher)}`, (m) => {
    $$('[data-undo]', m).forEach(b => b.onclick = async () => {
      await api('DELETE', `/api/classes/${classId}/points/${b.dataset.undo}`);
      b.closest('.item').remove(); toast('Point removed');
    });
  });
}
function historyList(points, showName, canUndo) {
  if (!points.length) return `<div class="empty"><div class="big">🌱</div>No points yet.</div>`;
  return `<div class="list history">${points.map(p => `<div class="item">
      <span style="font-size:1.4rem">${esc(p.icon)}</span>
      <div class="grow"><div class="title">${showName ? `${esc(p.student_name)} · ` : ''}${esc(p.label)}</div><div class="small muted">${ago(p.created_at)}</div></div>
      <span class="delta ${p.points >= 0 ? 'pos' : 'neg'}">${signed(p.points)}</span>
      ${canUndo ? `<button class="ghost sm" data-undo="${p.id}" title="Undo">↩</button>` : ''}</div>`).join('')}</div>`;
}

function addStudentsModal(classId) {
  modal(`<header><h2>Add students</h2><button class="ghost sm" data-close>✕</button></header>
    <form><label>Student names — one per line</label><textarea name="names" rows="8" placeholder="Ada\nAlan\nGrace"></textarea>
    <p class="small muted">Each student gets a personal 6-letter code to log in. You'll find them in “Student logins”.</p>
    <div class="error"></div><div class="row end"><button>Add students</button></div></form>`, (m, close) => {
    $('form', m).onsubmit = async e => {
      e.preventDefault();
      const names = e.target.names.value.split('\n').map(s => s.trim()).filter(Boolean);
      try { const r = await api('POST', `/api/classes/${classId}/students`, { names }); close(); toast(`Added ${r.students.length} students 🎉`); viewClass(classId, 'students'); }
      catch (err) { formError(m, err.message); }
    };
  });
}

function editStudentModal(classId, s) {
  modal(`<header>${avatar(s.avatar, 54)}<h2>Edit ${esc(s.name)}</h2><button class="ghost sm" data-close>✕</button></header>
    <form><label>Name</label><input name="name" value="${esc(s.name)}">
    <p class="small">Login code: <b class="code">${esc(s.login_code)}</b></p>
    <div class="error"></div>
    <div class="row"><button type="button" class="bad sm" id="remove">Remove from class</button><button type="button" class="ghost sm" id="reset">New login code</button>
    <div class="grow"></div><button>Save</button></div></form>`, (m, close) => {
    const url = `/api/classes/${classId}/students/${s.id}`;
    $('form', m).onsubmit = async e => { e.preventDefault(); await api('PATCH', url, { name: e.target.name.value }); close(); viewClass(classId, 'students'); };
    $('#reset', m).onclick = async () => { await api('PATCH', url, { resetCode: true }); close(); toast('New code created'); viewClass(classId, 'codes'); };
    const rm = $('#remove', m);
    rm.onclick = async () => {
      if (rm.dataset.sure) { await api('DELETE', url); close(); toast(`${s.name} removed`); viewClass(classId, 'students'); }
      else { rm.dataset.sure = 1; rm.textContent = 'Click again to confirm'; }
    };
  });
}

function randomPicker(data) {
  if (!data.students.length) return toast('Add students first');
  modal(`<header><h2>🎲 Random student</h2><button class="ghost sm" data-close>✕</button></header>
    <div style="text-align:center;padding:10px 0 20px"><div id="pick"></div><h2 id="pick-name" style="margin-top:10px"></h2>
    <div class="row" style="justify-content:center"><button class="ghost" id="again">Pick again</button><button class="good hidden" id="give">Give points</button></div></div>`, (m, close) => {
    let chosen;
    const spin = () => {
      $('#give', m).classList.add('hidden');
      let n = 0; const total = 14 + Math.floor(Math.random() * 6);
      const step = () => {
        chosen = data.students[Math.floor(Math.random() * data.students.length)];
        $('#pick', m).innerHTML = avatar(chosen.avatar, 130); $('#pick-name', m).textContent = chosen.name;
        if (++n < total) setTimeout(step, 50 + n * 12); else { chime(true); $('#give', m).classList.remove('hidden'); }
      };
      step();
    };
    $('#again', m).onclick = spin;
    $('#give', m).onclick = () => { close(); awardModal(data, [chosen.id]); };
    spin();
  });
}

function tabProjects(root, data) {
  const isTeacher = state.user.role === 'teacher';
  const id = data.class.id;
  root.innerHTML = `
    ${isTeacher ? `<div class="toolbar"><button id="new-a">＋ New project</button></div>` : ''}
    ${data.assignments.length ? '' : `<div class="empty"><div class="big">🧩</div><p>${isTeacher ? 'Create a project for your students to build in Snap!' : 'No projects yet. Check back soon!'}</p></div>`}
    <div class="list">${data.assignments.map(a => `<div class="item click" data-a="${a.id}">
      <div class="icon-badge">${MODES[modeOf(a)].icon}</div>
      <div class="grow"><div class="title">${esc(a.title)} ${modePill(a)}</div>
        <div class="small muted">${a.due_date ? `Due ${esc(new Date(a.due_date + 'T00:00').toLocaleDateString())} · ` : ''}${a.reward ? `⭐ ${a.reward} points for turning in` : 'No points for turning in'}</div></div>
      ${isTeacher
        ? `<span class="pill submitted">${a.submitted_count}/${data.students.length} turned in</span>${a.to_review ? `<span class="pill todo">${a.to_review} to review</span>` : ''}`
        : `<span class="pill ${a.my_status || 'todo'}">${a.my_status ? STATUS[a.my_status] : 'To do'}</span>`}${a.unread ? `<span class="pill todo" title="Unread messages">💬 ${a.unread} new</span>` : ''}
      </div>`).join('')}</div>`;
  $$('[data-a]', root).forEach(el => el.onclick = () => go(isTeacher ? `#/assignment/${el.dataset.a}` : `#/work/${el.dataset.a}`));
  if (isTeacher) $('#new-a', root).onclick = () => assignmentModal(id);
}

function assignmentModal(classId, a) {
  const editing = !!a;
  modal(`<header><h2>${editing ? 'Edit project' : 'New project'}</h2><button class="ghost sm" data-close>✕</button></header>
    <form>
      <label>Title</label><input name="title" value="${esc(a?.title)}" placeholder="Make the cat dance 🐱">
      <label>Instructions</label><textarea name="description" rows="5" placeholder="What should students build? Add hints and goals.">${esc(a?.description)}</textarea>
      <div class="row"><div class="grow"><label>Points for turning in</label><input name="reward" type="number" min="0" max="10" value="${a ? a.reward : 2}"></div>
        <div class="grow"><label>Due date (optional)</label><input name="due_date" type="date" value="${esc(a?.due_date)}"></div></div>
      <label>Mode</label>
      <div class="mode-pick">${Object.entries(MODES).map(([k, m]) => `<label class="mode-opt">
        <input type="radio" name="mode" value="${k}" ${modeOf(a) === k ? 'checked' : ''}>
        <span class="mode-card"><span class="mode-icon">${m.icon}</span><b>${m.label}</b><span class="small muted">${m.desc}</span></span></label>`).join('')}</div>
      <div id="tests-box" class="${hasTests(modeOf(a)) ? '' : 'hidden'}">
        <label>🧪 Tests <span class="small muted" style="font-weight:400">— students run them from the “Tests” tab of the terminal (or the PyCharm plugin)</span></label>
        <p class="small muted" style="margin:0 0 8px">Input lines are typed into the program's <code>input</code>/<code>ask</code> blocks, one per line.
          Expected output is everything the program prints (prompts don't count; trailing spaces are ignored).
          <b>Public</b> tests show students the input and expected output; <b>hidden</b> tests only show their own output and whether it matched.</p>
        <div class="tests-ed" id="tests-ed"></div>
        <button type="button" class="ghost sm" id="add-test">＋ Add test</button>
        <label>💡 AI hints for students <span class="small muted" style="font-weight:400">: the most help a student can get. Hints never give the fix.</span></label>
        <select name="hint_level">${[0, 1, 2, 3].map(l => `<option value="${l}" ${(a ? a.hint_level ?? 2 : 2) === l ? 'selected' : ''}>${HINT_LEVELS[l][0]}: ${HINT_LEVELS[l][1]}</option>`).join('')}</select>
      </div>
      ${editing ? '' : `<label>Starter project</label>
        <select name="starter"><option value="blank">Blank project</option><option value="build">Build a starter next</option><option value="file">Import a file (Snap! .xml, .logo/.txt for Logo, .py for Python)</option></select>
        <input name="file" type="file" accept=".xml,text/xml,.logo,.lgo,.txt,text/plain,.py,text/x-python" class="hidden" style="margin-top:8px">`}
      <div class="error"></div><div class="row end"><button>${editing ? 'Save' : 'Create project'}</button></div>
    </form>`, (m, close) => {
    const f = $('form', m);
    // tests editor (terminal mode only)
    const ed = $('#tests-ed', m);
    const renumber = () => $$('.test-row', ed).forEach((r, i) => {
      $('b', r).textContent = `Test ${i + 1}${$('[data-k=public]', r).checked ? '' : ' · 🔒 hidden'}`;
    });
    const addTest = (t = { input: '', expected: '', public: true }) => {
      const row = document.createElement('div');
      row.className = 'test-row';
      row.innerHTML = `<header><b></b>
          <label class="vis"><input type="checkbox" data-k="public" ${t.public ? 'checked' : ''}> Public</label>
          <button type="button" class="ghost sm" data-rm title="Remove test">✕</button></header>
        <div class="io"><div><label class="small">Input (one line per answer)</label><textarea data-k="input" rows="3" placeholder="Ada">${esc(t.input)}</textarea></div>
          <div><label class="small">Expected output</label><textarea data-k="expected" rows="3" placeholder="Hello, Ada!">${esc(t.expected)}</textarea></div></div>`;
      $('[data-rm]', row).onclick = () => { ed.removeChild(row); renumber(); };
      $('[data-k=public]', row).onchange = renumber;
      ed.appendChild(row); renumber();
      return row;
    };
    (a?.tests || []).forEach(t => addTest(t));
    $('#add-test', m).onclick = () => $('textarea', addTest()).focus();
    const readTests = () => $$('.test-row', ed).map(r => ({
      input: $('[data-k=input]', r).value, expected: $('[data-k=expected]', r).value, public: $('[data-k=public]', r).checked,
    })).filter(t => t.input.trim() || t.expected.trim());
    $$('input[name=mode]', m).forEach(r => r.onchange = () => $('#tests-box', m).classList.toggle('hidden', !hasTests(f.mode.value)));
    if (!editing) f.starter.onchange = () => f.file.classList.toggle('hidden', f.starter.value !== 'file');
    f.onsubmit = async e => {
      e.preventDefault();
      const body = { title: f.title.value, description: f.description.value, reward: f.reward.value, due_date: f.due_date.value, mode: f.mode.value };
      if (hasTests(f.mode.value)) { body.tests = readTests(); body.hint_level = f.hint_level.value; }
      try {
        if (editing) { await api('PUT', `/api/assignments/${a.id}`, body); close(); return viewAssignment(a.id); }
        if (f.starter.value === 'file') {
          const textMode = f.mode.value === 'logo' || f.mode.value === 'python';
          const what = f.mode.value === 'python' ? 'Python program (.py)' : 'Logo program (.logo or .txt)';
          if (!f.file.files[0]) return formError(m, textMode ? `Choose a ${what}` : 'Choose a .xml file exported from Snap!');
          body.starter_xml = await readFileAsText(f.file.files[0]);
          const snapXML = /^\s*<(project|snapdata)/.test(body.starter_xml);
          if (textMode && snapXML) return formError(m, `This mode needs a ${what}, not a Snap! project`);
          if (!textMode && !snapXML) return formError(m, "That file doesn't look like a Snap! project");
        }
        const r = await api('POST', `/api/classes/${classId}/assignments`, body);
        close();
        go(f.starter.value === 'build' ? `#/starter/${r.id}` : `#/assignment/${r.id}`);
      } catch (err) { formError(m, err.message); }
    };
  });
}

async function tabStory(root, data) {
  const isTeacher = state.user.role === 'teacher';
  const id = data.class.id;
  const { posts } = await api('GET', `/api/classes/${id}/posts`);
  root.innerHTML = `<div style="max-width:680px">
    ${isTeacher ? `<form class="card" id="composer" style="margin-bottom:16px"><textarea name="text" rows="3" placeholder="Share news, a challenge of the week, or a shout-out…"></textarea>
      <div class="row end" style="margin-top:10px"><button>Post to class</button></div></form>` : ''}
    <div class="list">${posts.map(p => `<div class="post">
      <div class="head">${avatar(p.author_avatar, 40)}<div class="grow"><b>${esc(p.author_name)}</b><div class="small muted">${ago(p.created_at)}</div></div>
        ${isTeacher ? `<button class="ghost sm" data-del="${p.id}">Delete</button>` : ''}</div>
      <p>${esc(p.text)}</p>
      ${p.submission_id ? `${p.thumbnail ? `<img class="thumb" src="${p.thumbnail}" alt="">` : ''}
        <div class="row" style="margin-top:10px"><span class="pill">🧩 ${esc(p.student_name)} · ${esc(p.assignment_title)}</span><a class="btn sm ghost" href="#/shared/${p.id}">▶ Open project</a></div>` : ''}
    </div>`).join('') || `<div class="empty"><div class="big">📣</div>Nothing posted yet.</div>`}</div></div>`;
  if (isTeacher) {
    $('#composer', root).onsubmit = async e => {
      e.preventDefault();
      try { await api('POST', `/api/classes/${id}/posts`, { text: e.target.text.value }); viewClass(id, 'story'); } catch (err) { toast(err.message); }
    };
    $$('[data-del]', root).forEach(b => b.onclick = async () => { await api('DELETE', `/api/classes/${id}/posts/${b.dataset.del}`); viewClass(id, 'story'); });
  }
}

function tabCodes(root, data) {
  root.innerHTML = `
    <div class="toolbar"><p class="grow muted" style="margin:0">Students log in at <b>${esc(location.origin)}</b> with their personal code.</p>
      <button class="ghost" id="print">🖨️ Print cards</button></div>
    <div class="codes">${data.students.map(s => `<div class="code-card">${avatar(s.avatar, 52)}
      <div><div><b>${esc(s.name)}</b></div><div class="code">${esc(s.login_code)}</div><div class="small muted">${esc(data.class.name)}</div></div></div>`).join('')
      || `<div class="empty"><div class="big">🔑</div>Add students first.</div>`}</div>`;
  $('#print', root).onclick = () => window.print();
}

function tabSettings(root, data) {
  const c = data.class;
  root.innerHTML = `<div class="two-col">
    <div class="card"><h2>Behaviors</h2><p class="muted small">The skills you reward (or nudge). Shown when you click a student.</p>
      <div class="list history">${data.behaviors.map(b => `<div class="item"><span style="font-size:1.4rem">${esc(b.icon)}</span>
        <div class="grow title">${esc(b.name)}</div><span class="delta ${b.points > 0 ? 'pos' : 'neg'}">${signed(b.points)}</span>
        <button class="ghost sm" data-delb="${b.id}">Remove</button></div>`).join('')}</div>
      <form id="addb" class="row" style="margin-top:12px">
        <input name="icon" placeholder="🌟" style="width:70px" maxlength="4">
        <input name="name" placeholder="New behavior" class="grow" style="width:auto">
        <input name="points" type="number" value="1" min="-5" max="5" style="width:80px">
        <button>Add</button></form>
    </div>
    <div class="card"><h2>Class</h2>
      <form id="cls"><label>Name</label><input name="name" value="${esc(c.name)}">
      <label>Color</label><div class="swatches">${CLASS_COLORS.map(col => `<button type="button" class="swatch ${col === classColor(c.color) ? 'on' : ''}" data-c="${col}" style="background:${col}"></button>`).join('')}</div>
      <div class="row end" style="margin-top:14px"><button>Save</button></div></form>
      <hr style="border:0;border-top:1px solid var(--line);margin:20px 0">
      <button class="bad" id="del-class">Delete class</button>
    </div></div>`;
  let color = classColor(c.color);
  $$('.swatch', root).forEach(s => s.onclick = () => { color = s.dataset.c; $$('.swatch', root).forEach(x => x.classList.toggle('on', x === s)); });
  $('#cls', root).onsubmit = async e => { e.preventDefault(); await api('PATCH', `/api/classes/${c.id}`, { name: e.target.name.value, color }); viewClass(c.id, 'settings'); toast('Saved'); };
  $('#addb', root).onsubmit = async e => {
    e.preventDefault();
    try { await api('POST', `/api/classes/${c.id}/behaviors`, Object.fromEntries(new FormData(e.target))); viewClass(c.id, 'settings'); } catch (err) { toast(err.message); }
  };
  $$('[data-delb]', root).forEach(b => b.onclick = async () => { await api('DELETE', `/api/classes/${c.id}/behaviors/${b.dataset.delb}`); viewClass(c.id, 'settings'); });
  const del = $('#del-class', root);
  del.onclick = async () => {
    if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = 'Click again to delete everything in this class'; return; }
    await api('DELETE', `/api/classes/${c.id}`); go('#/');
  };
}

async function tabMyPoints(root, data) {
  const { points } = await api('GET', `/api/classes/${data.class.id}/points`);
  const me = data.students.find(s => s.id === state.user.id);
  const pos = points.filter(p => p.points > 0).reduce((s, p) => s + p.points, 0);
  root.innerHTML = `<div class="two-col"><div>${historyList(points, false, false)}</div>
    <div class="card" style="text-align:center">${avatar(state.user.avatar, 110)}<h2 style="margin-top:10px">⭐ ${me ? me.points : 0} points</h2>
      <p class="muted">${pos} positive points earned so far. Keep coding! 💪</p>
      <button class="ghost sm" id="customise">🎨 Customise character</button></div></div>`;
  $('#customise', root).onclick = characterMaker;
}

function tabClassmates(root, data) {
  root.innerHTML = `<div class="grid students">${data.students.map(s => `<div class="student" style="cursor:default">
    ${avatar(s.avatar, 72)}<div class="name">${esc(s.name)}${s.id === state.user.id ? ' (you)' : ''}</div></div>`).join('')}</div>`;
}

// ---------------- assignment (teacher) ----------------
async function viewAssignment(aid) {
  if (state.user.role !== 'teacher') return go(`#/work/${aid}`);
  const data = await api('GET', `/api/assignments/${aid}`);
  const a = data.assignment, c = data.class;
  const subs = data.submissions;
  const counts = { submitted: 0, reviewed: 0, draft: 0, none: 0 };
  subs.forEach(s => counts[s.status || 'none']++);
  page([{ label: c.name, href: `#/class/${c.id}/projects` }, { label: a.title }], `
    <div class="two-col">
      <div>
        <h1>${esc(a.title)} ${modePill(a)}${a.bug_hunt ? ' <span class="pill bug">🐞 Bug hunt</span>' : ''}</h1>
        <div class="row" style="margin-bottom:16px">
          <span class="pill todo">${counts.submitted} to review</span><span class="pill reviewed">${counts.reviewed} reviewed</span>
          <span class="pill draft">${counts.draft} in progress</span><span class="pill">${counts.none} not started</span></div>
        <div class="gallery">${subs.map(s => `<div class="sub-card ${s.id ? '' : 'none'}" ${s.id ? `data-s="${s.id}"` : ''}>
          <div class="shot">${s.thumbnail ? `<img src="${s.thumbnail}" alt="">` : s.id ? '🧩' : '💤'}</div>
          <div class="meta">${avatar(s.avatar, 30)}<b class="grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.name)}</b>
            <span data-chat="${s.student_id}">${chatButton(s)}</span>
            ${s.tests_total ? `<span class="pill ${s.tests_passed === s.tests_total ? 'tests-all' : 'tests-some'}" title="Tests passed in the student's last test run">🧪 ${s.tests_passed}/${s.tests_total}</span>` : ''}
            ${s.id ? `<span class="pill ${s.status}">${s.status === 'reviewed' ? '★'.repeat(s.stars || 0) || 'Reviewed' : STATUS[s.status]}</span>` : '<span class="pill">Not started</span>'}</div>
        </div>`).join('') || '<div class="empty">No students in this class yet.</div>'}</div>
      </div>
      <div class="card">
        <h3>Instructions</h3><p class="desc">${esc(a.description) || '<span class="muted">No instructions.</span>'}</p>
        <p class="small muted">${a.reward ? `⭐ ${a.reward} points for turning in` : ''}${a.due_date ? ` · Due ${esc(a.due_date)}` : ''}</p>
        ${a.test_count ? `<p class="small muted">🧪 ${a.test_count} test${a.test_count > 1 ? 's' : ''} (${a.public_test_count} public, ${a.test_count - a.public_test_count} hidden)</p>` : ''}
        <p class="small muted">${MODES[modeOf(a)].icon} ${MODES[modeOf(a)].label} · Starter: ${a.has_starter ? '✅ custom starter project' : 'blank project'}</p>
        <div class="list">
          ${a.test_count ? `<a class="btn" href="#/pulse/${a.id}">📊 Class pulse</a>` : ''}
          ${modeOf(a) === 'python' && a.test_count ? `<a class="btn ghost" href="#/bugs/${a.id}">🐞 ${a.bug_hunt ? 'Edit bug hunt' : 'Make it a bug hunt'}</a>` : ''}
          <a class="${a.test_count ? 'btn ghost' : 'btn'}" href="#/starter/${a.id}">${MODES[modeOf(a)].icon} ${a.has_starter ? 'Edit' : 'Build'} starter in ${editorName(a)}</a>
          <button class="ghost" id="edit">✏️ Edit details</button>
          <button class="ghost" id="del">🗑️ Delete project</button>
        </div>
      </div>
    </div>`);
  $$('[data-s]').forEach(el => el.onclick = () => go(`#/review/${el.dataset.s}`));
  // 💬 opens the thread right here; kept fresh so new questions show up during a lesson
  const slots = $$('[data-chat]');
  const bindChat = (slot, s) => {
    slot.innerHTML = chatButton(s);
    const b = $('button', slot);
    if (b) b.onclick = e => {
      e.stopPropagation();
      modal(`<header><h2>💬 ${esc(s.name)}</h2><button class="ghost sm" data-close>Close</button></header><div id="modal-chat"></div>`,
        m => projectChat($('#modal-chat', m), a.id, { student: s.student_id, placeholder: `Reply to ${s.name}…`,
          onUnread: n => { if (!n) bindChat(slot, Object.assign(s, { unread: 0, messages: s.messages || 1 })); } }));
    };
  };
  const bindAll = list => slots.forEach(slot => { const s = list.find(x => String(x.student_id) === slot.dataset.chat); if (s) bindChat(slot, s); });
  bindAll(subs);
  const chatTimer = setInterval(async () => {
    if (!slots.some(x => x.isConnected)) return clearInterval(chatTimer);
    try { bindAll((await api('GET', `/api/assignments/${a.id}`)).submissions); } catch (_) {}
  }, 10000);
  $('#edit').onclick = () => assignmentModal(c.id, a);
  const del = $('#del');
  del.onclick = async () => {
    if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = 'Click again — this deletes all student work'; return; }
    await api('DELETE', `/api/assignments/${a.id}`); go(`#/class/${c.id}/projects`);
  };
}

const chatButton = s => (s.messages ? `<button type="button" class="ghost sm" title="Chat with ${esc(s.name)}">💬${unreadBadge(s.unread)}</button>` : '');

// ---------------- bug hunt (teacher) ----------------
const BUG_CONCEPTS = ['loop bounds (off-by-one)', 'type conversion (input is text)', 'conditions and comparisons', 'updating a variable in a loop',
  'indentation / what is inside the loop', 'operator precedence', 'string formatting of the output'];

// line diff (LCS) between the solution and a buggy version: [{t:' '|'-'|'+', l}]
function lineDiff(a, b) {
  const x = a.replace(/\s+$/, '').split('\n'), y = b.replace(/\s+$/, '').split('\n');
  const dp = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--)
    dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { out.push({ t: ' ', l: x[i] }); i++; j++; }
    else if (i < x.length && (j >= y.length || dp[i + 1][j] >= dp[i][j + 1])) out.push({ t: '-', l: x[i++] });
    else out.push({ t: '+', l: y[j++] });
  }
  return out;
}
// show only changed lines with 2 lines of context
function diffHTML(a, b) {
  const d = lineDiff(a, b), keep = new Set();
  d.forEach((r, i) => { if (r.t !== ' ') for (let k = i - 2; k <= i + 2; k++) keep.add(k); });
  if (!keep.size) return '<div class="small muted">No change from the solution.</div>';
  let html = '', last = -1;
  d.forEach((r, i) => {
    if (!keep.has(i)) return;
    if (last >= 0 && i > last + 1) html += '<span class="gap">⋯</span>\n';
    html += `<span class="${r.t === '+' ? 'add' : r.t === '-' ? 'del' : ''}">${r.t} ${esc(r.l)}</span>\n`; last = i;
  });
  return `<pre class="diff">${html}</pre>`;
}

async function viewBugs(aid) {
  const [info, data] = await Promise.all([api('GET', `/api/assignments/${aid}/bugs`), api('GET', `/api/assignments/${aid}`)]);
  const a = data.assignment, c = data.class;
  // variants on the page: saved ones (kept) + new proposals; each {title, concept, explanation, symptom, code, check, keep}
  let variants = info.variants.map(v => ({ ...v, keep: true, check: null }));
  let spread = info.spread, busy = false;
  page([{ label: c.name, href: `#/class/${c.id}/projects` }, { label: a.title, href: `#/assignment/${a.id}` }, { label: 'Bug hunt' }], `
    <h1>🐞 Bug hunt</h1>
    <p class="muted" style="max-width:760px">Students get a program with a bug to <b>find and fix</b> instead of writing one from scratch.
      Give the working solution, choose what to practise, and approve the bugs. Each bug is run against your ${a.test_count} tests, so you can see it is detectable.</p>
    <section class="card bug-step"><h2>1. Working solution</h2>
      <p class="small muted">Only you see this. It must pass every test.</p>
      <textarea id="solution" class="code-ta" rows="12" spellcheck="false">${esc(info.solution || info.starter)}</textarea>
      <div class="row"><button class="ghost sm" id="check-sol">▶ Check against the tests</button><span id="sol-res" class="small"></span></div></section>
    <section class="card bug-step"><h2>2. What should students practise?</h2>
      <input id="concept" placeholder="e.g. loop bounds (off-by-one)" value="">
      <div class="chips">${BUG_CONCEPTS.map(k => `<button type="button" class="chip" data-concept="${esc(k)}">${esc(k)}</button>`).join('')}</div>
      <div class="row" style="margin-top:10px">
        <label class="small">Bugs <select id="count">${[1, 2, 3, 4].map(n => `<option ${n === 3 ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="small">Difficulty <select id="difficulty"><option value="clear">Clear: spot it by comparing outputs</option><option value="subtle">Subtle: needs careful reading</option></select></label>
        <div class="grow"></div>
        <button class="ghost sm" id="manual">✏️ Write a bug myself</button>
        ${info.ai ? '<button class="sm" id="propose">✨ Propose bugs</button>' : '<span class="small muted">AI is off (no OPENAI_API_KEY): write bugs yourself.</span>'}
      </div></section>
    <section id="variants"></section>
    <section class="card bug-step" id="dist"></section>`);

  const sol = () => $('#solution').value;
  $('#check-sol').onclick = async () => {
    const out = $('#sol-res'); out.textContent = '⏳ Running…';
    try {
      const r = await api('POST', `/api/assignments/${aid}/bugs/check`, { code: sol(), reference: sol() });
      out.innerHTML = r.passed === r.total ? `<span class="ok">✅ Passes all ${r.total} tests</span>`
        : `<span class="bad">❌ Passes ${r.passed}/${r.total}: test ${r.results.find(x => !x.pass).id + 1} fails${r.results.find(x => !x.pass).error ? ` (${esc(r.results.find(x => !x.pass).error.split('\n').filter(Boolean).pop())})` : ''}</span>`;
    } catch (e) { out.textContent = '⚠️ ' + e.message; }
  };
  $$('[data-concept]').forEach(b => b.onclick = () => { $('#concept').value = b.dataset.concept; });

  const verdict = ch => {
    if (!ch) return '<span class="pill">not checked yet</span>';
    const ok = ch.passed < ch.total && !ch.warnings.length;
    return `<span class="pill ${ok ? 'tests-all' : 'tests-some'}">${ok ? '✔ detectable' : '⚠ check this'}: fails ${ch.total - ch.passed}/${ch.total} tests</span>
      ${ch.warnings.map(w => `<div class="small warn">⚠ ${esc(w)}</div>`).join('')}`;
  };
  function renderVariants() {
    const root = $('#variants');
    root.innerHTML = !variants.length ? '' : `<h2 style="margin:24px 0 10px">3. Bugs to use</h2>` + variants.map((v, i) => `
      <article class="card bug-card ${v.keep ? 'kept' : ''}" data-i="${i}">
        <header class="row"><label class="keep"><input type="checkbox" data-k="keep" ${v.keep ? 'checked' : ''}> Use</label>
          <input class="grow title-in" data-k="title" value="${esc(v.title)}" placeholder="Name of the bug (only you see it)">
          <span class="pill">${esc(v.concept || 'bug')}</span>
          <button class="ghost sm" data-act="recheck">↻ Check</button><button class="ghost sm" data-act="rm" title="Remove">🗑</button></header>
        <div class="row" style="margin:6px 0">${verdict(v.check)}</div>
        ${v.explanation ? `<p class="small"><b>What it teaches:</b> ${esc(v.explanation)}</p>` : ''}
        ${v.symptom ? `<p class="small muted"><b>Students will see:</b> ${esc(v.symptom)}</p>` : ''}
        ${diffHTML(sol(), v.code)}
        <details><summary class="small">Edit the code</summary><textarea class="code-ta" data-k="code" rows="10" spellcheck="false">${esc(v.code)}</textarea></details>
      </article>`).join('');
    $$('.bug-card', root).forEach(card => {
      const v = variants[card.dataset.i];
      $('[data-k=keep]', card).onchange = e => { v.keep = e.target.checked; card.classList.toggle('kept', v.keep); renderDist(); };
      $('[data-k=title]', card).oninput = e => { v.title = e.target.value; renderDist(); };
      $('[data-k=code]', card).onchange = e => { v.code = e.target.value; v.check = null; recheck(v); };
      $('[data-act=rm]', card).onclick = () => { variants.splice(card.dataset.i, 1); renderVariants(); renderDist(); };
      $('[data-act=recheck]', card).onclick = () => recheck(v);
    });
  }
  async function recheck(v) {
    try { v.check = await api('POST', `/api/assignments/${aid}/bugs/check`, { code: v.code, reference: sol() }); }
    catch (e) { toast(e.message); }
    renderVariants();
  }
  function renderDist() {
    const kept = variants.filter(v => v.keep);
    const order = [...info.students].sort((x, y) => x.id - y.id);
    const who = k => order.filter((s, i) => (spread ? i % kept.length : 0) === k);
    $('#dist').innerHTML = `<h2>4. Who gets which bug</h2>
      ${kept.length ? `<div class="seg-row">
        <label><input type="radio" name="spread" value="0" ${spread ? '' : 'checked'}> Same bug for everyone <span class="small muted">(the first one)</span></label>
        <label><input type="radio" name="spread" value="1" ${spread ? 'checked' : ''} ${kept.length < 2 ? 'disabled' : ''}> Spread the bugs across the class</label></div>
        <ul class="who-gets">${kept.map((v, k) => who(k).length || !spread ? `<li><b>${k + 1}. ${esc(v.title || 'Bug')}</b>: ${who(k).map(s => esc(s.name)).join(', ') || '<span class="muted">nobody</span>'}</li>` : '').join('')}</ul>
        <p class="small muted">Students who already started this project keep their own code. ${spread ? 'Spreading bugs lets students explain their bug to a classmate who had a different one.' : ''}</p>`
        : '<p class="muted">No bugs selected yet. Saving now turns the bug hunt off and students start from the normal starter.</p>'}
      <div class="row end"><button id="save-bugs">💾 Save bug hunt</button></div>`;
    $$('input[name=spread]').forEach(r => r.onchange = () => { spread = r.value === '1'; renderDist(); });
    $('#save-bugs').onclick = async () => {
      try {
        const r = await api('PUT', `/api/assignments/${aid}/bugs`, { solution: sol(), spread, variants: kept });
        toast(r.variants.length ? `🐞 Bug hunt saved with ${r.variants.length} bug${r.variants.length > 1 ? 's' : ''}` : 'Bug hunt turned off');
        go(`#/assignment/${aid}`);
      } catch (e) { toast(e.message, 4000); }
    };
  }
  $('#manual').onclick = () => {
    variants.push({ title: 'My bug', concept: $('#concept').value.trim(), explanation: '', symptom: '', code: sol(), check: null, keep: true });
    renderVariants(); renderDist();
    const cards = $$('.bug-card'); const last = cards[cards.length - 1];
    $('details', last).open = true; $('textarea', last).focus();
  };
  const pb = $('#propose');
  if (pb) pb.onclick = async () => {
    if (busy) return;
    busy = true; pb.disabled = true; pb.textContent = '⏳ Writing and testing bugs…';
    try {
      const r = await api('POST', `/api/assignments/${aid}/bugs/propose`, { solution: sol(), concept: $('#concept').value, count: $('#count').value, difficulty: $('#difficulty').value });
      variants.push(...r.variants.map(v => ({ ...v, keep: v.check.passed < v.check.total && !v.check.warnings.length })));
      renderVariants(); renderDist();
      if (!r.variants.length) toast('No usable bug came back. Try again or describe the concept differently.', 4000);
    } catch (e) { toast(e.message, 5000); }
    finally { busy = false; pb.disabled = false; pb.textContent = '✨ Propose more bugs'; }
  };
  $('#solution').addEventListener('change', () => renderVariants()); // diffs follow the solution
  renderVariants(); renderDist();
  variants.forEach(v => recheck(v)); // saved bugs: show their current verdict
}

// ---------------- hints (student) ----------------
function studentHints(root, aid) {
  let data = null, asking = false;
  const render = () => {
    if (!data) return;
    const st = data.status;
    if (!st.max) { root.innerHTML = ''; return; }
    root.innerHTML = `<div class="hint-card">
      <h3>💡 Hints</h3>
      ${data.hints.map(h => `<div class="hint lvl${h.level}">
        <div class="row"><span class="pill">${HINT_LEVELS[h.level][0]}</span><span class="small muted grow">${esc(h.concept)}</span>
          <button class="ghost sm ${h.helpful === true ? 'on' : ''}" data-rate="${h.id}" data-v="1" title="This helped">👍</button>
          <button class="ghost sm ${h.helpful === false ? 'on' : ''}" data-rate="${h.id}" data-v="0" title="This didn't help">👎</button></div>
        <p>${esc(h.hint)}</p>${h.experiment ? `<p class="exp">🔬 <b>Try this:</b> ${esc(h.experiment)}</p>` : ''}</div>`).join('')}
      ${st.available
        ? `<button class="sm" id="ask-hint" ${asking ? 'disabled' : ''}>${asking ? '⏳ Thinking…' : data.hints.length ? '💡 Next hint' : '💡 Get a hint'}</button>`
        : `<p class="small muted">${esc(st.reason)}</p>`}
      <p class="small muted">Hints never give you the answer. Your teacher allows up to <b>${HINT_LEVELS[st.max][0].toLowerCase()}</b> hints and can see the ones you get.</p>
    </div>`;
    const ask = $('#ask-hint', root);
    if (ask) ask.onclick = async () => {
      asking = true; render();
      try { const r = await api('POST', `/api/assignments/${aid}/hint`); data = { hints: r.hints, status: r.status }; }
      catch (e) { toast(e.message, 4000); await reload(); }
      finally { asking = false; render(); }
    };
    $$('[data-rate]', root).forEach(b => b.onclick = async () => {
      const h = data.hints.find(x => x.id === Number(b.dataset.rate));
      const v = b.dataset.v === '1';
      const helpful = h.helpful === v ? null : v;
      try { await api('POST', `/api/hints/${h.id}/rate`, { helpful }); h.helpful = helpful; render(); } catch (e) { toast(e.message); }
    });
  };
  const reload = async () => { try { data = await api('GET', `/api/assignments/${aid}/hints`); render(); } catch (_) {} };
  reload();
  return { reload };
}

// ---------------- class pulse (teacher) ----------------
const PULSE = {
  stuck: { icon: '🧱', label: 'Stuck', hint: 'Many runs, no better score' },
  working: { icon: '🛠️', label: 'Working', hint: 'Making progress' },
  solved: { icon: '✅', label: 'Solved', hint: 'Latest full run passes' },
  not_started: { icon: '💤', label: 'Not started', hint: 'No test runs yet' },
};

async function viewPulse(aid) {
  if (state.user.role !== 'teacher') return go(`#/work/${aid}`);
  let data = await api('GET', `/api/assignments/${aid}/pulse`);
  const a = data.assignment, c = data.class;
  let busy = false;
  page([{ label: c.name, href: `#/class/${c.id}/projects` }, { label: a.title, href: `#/assignment/${a.id}` }, { label: 'Class pulse' }], `
    <div class="pulse-head">
      <div class="grow"><h1>📊 Class pulse</h1>
        <p class="muted">How the class is doing on <b>${esc(a.title)}</b>, from every test run your students make. Updates live.</p></div>
    </div>
    <section class="pulse-status" id="p-status"></section>
    <div class="two-col pulse-cols">
      <section id="p-ai"></section>
      <div><section class="card" id="p-tests"></section><section class="card hidden" id="p-bugs" style="margin-top:20px"></section><section class="card" id="p-hints" style="margin-top:20px"></section></div>
    </div>`);
  const byId = () => new Map(data.students.map(s => [s.id, s]));

  function renderStatus() {
    const groups = Object.keys(PULSE).map(k => [k, data.students.filter(s => s.status === k)]);
    $('#p-status').innerHTML = groups.map(([k, list]) => `
      <div class="card pulse-col ${k}">
        <header><span class="n">${list.length}</span><b>${PULSE[k].icon} ${PULSE[k].label}</b></header>
        <div class="small muted">${PULSE[k].hint}</div>
        <ul>${list.map(s => `<li title="${esc(s.reason)}">${avatar(s.avatar, 26)}<span class="grow"><b>${esc(s.name)}</b>
          <span class="small muted">${esc(s.reason)}${s.hints ? ` · 💡 ${s.hints}` : ''}${s.last_at ? ` · ${ago(s.last_at)}` : ''}</span></span></li>`).join('') || '<li class="small muted">Nobody</li>'}</ul>
      </div>`).join('');
  }

  function renderBugs() {
    const root = $('#p-bugs'), byBug = new Map();
    data.students.filter(s => s.bug).forEach(s => {
      const b = byBug.get(s.bug_index) || { title: s.bug, list: [] };
      b.list.push(s); byBug.set(s.bug_index, b);
    });
    root.classList.toggle('hidden', !byBug.size);
    root.innerHTML = `<h3>🐞 Planted bugs</h3>${[...byBug].sort((x, y) => x[0] - y[0]).map(([i, b]) => {
      const fixed = b.list.filter(s => s.status === 'solved');
      return `<div class="pulse-test"><div class="row"><b class="grow">${i + 1}. ${esc(b.title)}</b><span class="small"><b>${fixed.length}</b>/${b.list.length} fixed</span></div>
        <div class="bar good"><i style="width:${b.list.length ? Math.round(100 * fixed.length / b.list.length) : 0}%"></i></div>
        <div class="small muted">${b.list.map(s => `${s.status === 'solved' ? '✅ ' : s.status === 'stuck' ? '🧱 ' : ''}${esc(s.name)}`).join(', ')}</div></div>`;
    }).join('')}${byBug.size > 1 ? '<p class="small muted">Idea: pair a student who fixed one bug with someone who has another, and have them explain their bug to each other.</p>' : ''}`;
  }

  function renderTests() {
    $('#p-tests').innerHTML = `<h3>🧪 Where the class fails</h3>
      <p class="small muted">Each student's latest result per test.</p>
      ${data.tests.map(t => {
        const pct = t.tried ? Math.round(100 * t.failing / t.tried) : 0;
        return `<div class="pulse-test"><div class="row"><b class="grow">Test ${t.id + 1} <span class="pill">${t.public ? 'public' : 'hidden'}</span></b>
          <span class="small"><b>${t.failing}</b>/${t.tried} failing</span></div>
          <div class="bar"><i style="width:${pct}%"></i></div>
          <code class="small">${esc(t.input.split('\n').slice(0, 3).join(' ⏎ ') || '(no input)')}</code></div>`;
      }).join('')}`;
  }

  const people = (ids, current) => ids.map(id => byId().get(id)).filter(Boolean).map(s => {
    const moved = current && s.status === 'solved';
    return `<span class="who ${moved ? 'moved' : ''}" title="${esc(s.name)}${moved ? ' (solved since)' : ''}">${avatar(s.avatar, 24)}${esc(s.name)}${moved ? ' ✅' : ''}</span>`;
  }).join('');

  // the AI only saw anonymous labels (S1, S2…); show the teacher names instead
  const named = text => esc(text).replace(/\bS(\d+)\b/g, (m, n) => {
    const s = data.insight && data.insight.labels && byId().get(data.insight.labels['S' + n]);
    return s ? `<b>${esc(s.name)}</b>` : 'another student';
  });

  function renderAI() {
    const root = $('#p-ai'), ins = data.insight;
    const struggling = data.students.filter(s => s.status === 'stuck' || s.status === 'working').length;
    const btn = label => data.ai
      ? `<button id="analyze" ${busy ? 'disabled' : ''}>${busy ? '⏳ Analysing… (≈ 20 s)' : label}</button>`
      : `<p class="small muted">AI analysis is off. Start the server with <code>OPENAI_API_KEY</code> set to enable it.</p>`;
    if (!ins) {
      root.innerHTML = `<div class="card pulse-intro"><h2>🔍 Shared misconceptions</h2>
        <p>The AI reads the code and failing tests of the ${struggling} student${struggling === 1 ? '' : 's'} still working, works out
        <i>why</i> each program fails, then groups students who share the same misunderstanding.</p>
        <p class="small muted">It sees anonymous labels, never names. It won't write fixes: you get questions to ask and options for the next lesson, and you decide.</p>
        ${btn('🔍 Find shared misconceptions')}</div>`;
    } else {
      const fresh = data.new_runs_since_insight;
      root.innerHTML = `
        <div class="row pulse-ai-head"><h2 class="grow">🔍 Shared misconceptions</h2>
          <span class="small muted">Analysed ${ago(ins.created_at)} · ${ins.diagnosed} run${ins.diagnosed === 1 ? '' : 's'} diagnosed${fresh ? ` · <b>${fresh} new run${fresh === 1 ? '' : 's'} since</b>` : ''}</span>
          ${data.ai ? `<button class="${fresh ? '' : 'ghost'} sm" id="analyze" ${busy ? 'disabled' : ''}>${busy ? '⏳ Analysing…' : '↻ Re-analyse'}</button>` : ''}</div>
        ${ins.observations.length ? `<div class="card pulse-obs"><b>What stands out</b><ul>${ins.observations.map(o => `<li>${named(o)}</li>`).join('')}</ul></div>` : ''}
        ${ins.groups.map((g, i) => `
          <article class="card pulse-group ${g.verdict || ''}">
            <header><h3 class="grow">${named(g.title)}</h3><span class="pill">${esc(g.concept)}</span><span class="pill todo">${g.students.length} student${g.students.length === 1 ? '' : 's'}</span></header>
            <p>${named(g.summary)}</p>
            <div class="people">${people(g.students, true)}</div>
            ${g.helpers.length ? `<div class="people helpers"><span class="small"><b>🤝 Had this too and solved it:</b></span>${people(g.helpers)}</div>` : ''}
            ${g.example ? `<details><summary>Anonymous example to discuss</summary><pre class="pulse-code">${esc(g.example)}</pre></details>` : ''}
            <div class="pulse-lists">
              <div><b>💬 Questions to ask</b><ul>${g.questions.map(q => `<li>${esc(q)}</li>`).join('')}</ul></div>
              <div><b>🗓️ Options for next lesson</b><ul>${g.options.map(o => `<li>${named(o)}</li>`).join('')}</ul></div>
            </div>
            <footer class="row"><span class="small muted grow">Does this match what you see in class?</span>
              <button class="sm ${g.verdict === 'agree' ? '' : 'ghost'}" data-v="agree" data-g="${i}">👍 Accurate</button>
              <button class="sm ${g.verdict === 'disagree' ? 'bad' : 'ghost'}" data-v="disagree" data-g="${i}">👎 Not accurate</button></footer>
          </article>`).join('') || '<div class="card muted">No shared misconception found.</div>'}`;
      $$('[data-v]', root).forEach(b => b.onclick = async () => {
        const g = ins.groups[b.dataset.g];
        const verdict = g.verdict === b.dataset.v ? null : b.dataset.v;
        try { await api('POST', `/api/insights/${ins.id}/verdict`, { group: Number(b.dataset.g), verdict }); g.verdict = verdict; renderAI(); }
        catch (e) { toast(e.message); }
      });
    }
    const an = $('#analyze', root);
    if (an) an.onclick = async () => {
      busy = true; renderAI();
      try {
        const r = await api('POST', `/api/assignments/${aid}/pulse/analyze`);
        data.insight = r.insight; data.new_runs_since_insight = 0;
      } catch (e) { toast(e.message, 4500); }
      finally { busy = false; renderAI(); }
    };
  }

  let hintData = null;
  async function renderHints() {
    try { hintData = await api('GET', `/api/assignments/${aid}/hints`); } catch (_) { return; }
    const root = $('#p-hints'), hs = hintData.hints;
    const rated = hs.filter(h => h.helpful !== null), up = rated.filter(h => h.helpful).length;
    root.innerHTML = `<h3>💡 Hints given</h3>
      <label class="small">Most help students can get</label>
      <select id="hint-level">${[0, 1, 2, 3].map(l => `<option value="${l}" ${hintData.hint_level === l ? 'selected' : ''}>${HINT_LEVELS[l][0]}: ${HINT_LEVELS[l][1]}</option>`).join('')}</select>
      <p class="small muted">${hs.length} hint${hs.length === 1 ? '' : 's'} so far${rated.length ? ` · students found ${up}/${rated.length} rated hints helpful` : ''}.</p>
      <div class="hint-log">${hs.slice(0, 30).map(h => `<details><summary>${avatar(h.avatar, 20)} <b>${esc(h.name)}</b>
          <span class="pill">${HINT_LEVELS[h.level][0]}</span> <span class="small muted">at ${h.passed}/${h.total} · ${ago(h.created_at)}${h.helpful === true ? ' · 👍' : h.helpful === false ? ' · 👎' : ''}</span></summary>
        <p class="small">${esc(h.hint)}</p>${h.experiment ? `<p class="small">🔬 ${esc(h.experiment)}</p>` : ''}</details>`).join('')}</div>`;
    $('#hint-level', root).onchange = async e => {
      try { await api('PUT', `/api/assignments/${aid}`, { hint_level: e.target.value }); toast(`Hints: ${HINT_LEVELS[e.target.value][0]}`); }
      catch (err) { toast(err.message); }
    };
  }

  renderStatus(); renderTests(); renderBugs(); renderAI(); renderHints();
  // live during a lesson: refresh statuses and test bars (not the AI analysis) every 30 s
  const timer = setInterval(async () => {
    try {
      const fresh = await api('GET', `/api/assignments/${aid}/pulse`);
      data = { ...fresh, insight: busy ? data.insight : fresh.insight };
      renderStatus(); renderTests(); renderBugs(); if (!busy) renderAI();
      if (!document.activeElement || document.activeElement.id !== 'hint-level') renderHints();
    } catch (_) {}
  }, 30000);
  cleanup = () => clearInterval(timer);
}

// ---------------- project chat ----------------
// One thread per student and project. `student` is only set on the teacher's side.
// Polls while it is in the page and stops by itself once it is removed.
function projectChat(root, aid, { student, onUnread = () => {}, placeholder }) {
  const url = `/api/assignments/${aid}/messages`, q = student ? `student=${student}&` : '';
  root.innerHTML = `<div class="chat-log" role="log" aria-live="polite"><p class="small muted chat-empty">No messages yet.</p></div>
    <form class="chat-form"><textarea rows="2" maxlength="1000" placeholder="${esc(placeholder)}" aria-label="Message"></textarea>
    <button class="sm">Send</button></form>`;
  const log = $('.chat-log', root), form = $('form', root), input = $('textarea', root), send = $('button', root);
  let lastId = 0, busy = null;
  const visible = () => {
    const r = log.getBoundingClientRect();
    return !document.hidden && r.height > 0 && r.top < window.innerHeight && r.bottom > 0;
  };
  async function refresh() {
    const d = await api('GET', `${url}?${q}read=${visible() ? 1 : 0}`);
    const fresh = d.messages.filter(m => m.id > lastId);
    if (fresh.length) {
      $('.chat-empty', log)?.remove();
      log.insertAdjacentHTML('beforeend', fresh.map(m => `<div class="msg ${m.mine ? 'mine' : ''}">
        <div class="small muted">${m.mine ? 'You' : esc(m.sender)} · ${ago(m.created_at)}</div><div class="bubble">${esc(m.text)}</div></div>`).join(''));
      lastId = fresh[fresh.length - 1].id;
      log.scrollTop = log.scrollHeight;
    }
    onUnread(d.unread);
  }
  const poll = () => (busy = busy || refresh().catch(() => {}).finally(() => { busy = null; }));
  form.onsubmit = async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || send.disabled) return;
    send.disabled = true;
    try { await api('POST', `${url}?${q}`, { text }); input.value = ''; await busy; await poll(); }
    catch (err) { toast(err.message); }
    finally { send.disabled = false; }
  };
  input.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
  poll();
  const timer = setInterval(() => { if (root.isConnected) poll(); else clearInterval(timer); }, 4000);
  return {
    open() { $('#side')?.classList.remove('collapsed'); root.scrollIntoView({ block: 'nearest' }); input.focus(); poll(); },
  };
}
const unreadBadge = n => (n ? ` <span class="unread">${n}</span>` : '');

// ---------------- editor screens ----------------
function editorShell(crumbs, barHTML, sideHTML, what = 'Snap!') {
  page(crumbs, `<div class="editor">
    <div class="editor-bar">${barHTML}</div>
    <div class="editor-body"><div id="snap-host" style="flex:1;display:flex;min-width:0"><div class="empty" id="snap-loading" style="margin:auto">⏳ Starting ${what}…</div></div>
    ${sideHTML != null ? `<aside class="side" id="side">${sideHTML}</aside>` : ''}</div></div>`, true);
}
async function startSnap(mode) {
  const host = $('#snap-host');
  const snap = await mountSnap(host, mode);
  $('#snap-loading')?.remove();
  return snap;
}
function guardUnload(snap) {
  const h = e => { if (snap.dirty()) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', h);
  return () => window.removeEventListener('beforeunload', h);
}

// student working on an assignment
async function viewWork(aid) {
  const data = await api('GET', `/api/assignments/${aid}`);
  const a = data.assignment, c = data.class;
  let sub = data.submission;
  const feedbackHTML = () => sub && (sub.feedback || sub.stars)
    ? `<div class="card" style="background:#f2f2f2;box-shadow:none;margin-bottom:14px"><h3>Feedback from your teacher</h3>
        <div class="stars-show">${'★'.repeat(sub.stars || 0)}<span>${'★'.repeat(3 - (sub.stars || 0))}</span></div>
        <p class="desc">${esc(sub.feedback) || 'Great work!'}</p></div>` : '';
  editorShell([{ label: c.name, href: `#/class/${c.id}/projects` }, { label: a.title }],
    `<span class="title">${esc(a.title)}</span>${modePill(a)}<span class="pill ${sub?.status || 'todo'}" id="status">${sub ? STATUS[sub.status] : 'To do'}</span>
     <span class="save-state" id="save-state"></span><div class="grow"></div>
     <button class="ghost sm" id="toggle">📋 Instructions</button>
     <button class="ghost sm" id="ask">💬 Ask teacher<span id="ask-unread"></span></button>
     <button class="ghost sm" id="save" disabled>💾 Save</button>
     <button class="good sm" id="submit" disabled>📬 ${sub && sub.status !== 'draft' ? 'Turn in again' : 'Turn in'}</button>`,
    `<div id="fb">${feedbackHTML()}</div>${a.bug_hunt ? `<div class="bug-banner"><b>🐞 Bug hunt</b><br>This program has a bug. Run the tests, work out what goes wrong and fix it. Change as little as you can: no need to rewrite it!</div>` : ''}<h3>Instructions</h3><p class="desc">${esc(a.description) || '<span class="muted">Have fun building!</span>'}</p>
     ${modeOf(a) === 'python' ? `<p class="small muted">🐍 Best done in <b>PyCharm</b>: open the <b>AulaHack</b> tool window, log in with your code and open this project. You can also edit, run and test here.</p>` : ''}
     ${a.test_count ? `<p class="small muted">🧪 ${a.test_count} test${a.test_count > 1 ? 's' : ''} to pass — ${modeOf(a) === 'python' ? 'press <b>Run tests</b> below the code, or run them from PyCharm' : 'open the <b>Tests</b> tab in the terminal'}.${sub && sub.tests_total ? ` Last run: ${sub.tests_passed}/${sub.tests_total} passed.` : ''}</p>` : ''}
     ${a.reward ? `<p class="small muted">⭐ Turn it in to earn ${a.reward} points.</p>` : ''}${a.due_date ? `<p class="small muted">📅 Due ${esc(a.due_date)}</p>` : ''}
     ${a.test_count ? '<div id="hints"></div>' : ''}
     <div class="chat-card"><h3>💬 Ask your teacher</h3><div id="chat"></div></div>`, editorName(a));
  // mounted before Snap! starts, so a question can be asked even while (or if) the editor fails to load
  const chat = projectChat($('#chat'), aid, { placeholder: 'What are you stuck on?',
    onUnread: n => { const el = $('#ask-unread'); if (el) el.innerHTML = unreadBadge(n); } });
  $('#ask').onclick = () => chat.open();
  $('#toggle').onclick = () => $('#side').classList.toggle('collapsed');
  if (sub && sub.status === 'draft' && !sub.feedback && window.innerWidth < 860) $('#side').classList.add('collapsed');

  const [snap, project] = await Promise.all([startSnap(modeOf(a)), api('GET', `/api/assignments/${aid}/project`)]);
  snap.load(project.xml, a.title);
  $('#save').disabled = $('#submit').disabled = false;

  let saving = false;
  const stateEl = $('#save-state');
  async function save(submit = false) {
    if (saving) return; saving = true;
    stateEl.textContent = 'Saving…';
    try {
      const r = await api('PUT', `/api/assignments/${aid}/submission`, { xml: snap.xml(), thumbnail: snap.thumbnail(), submit });
      snap.clean();
      sub = { ...(sub || {}), status: r.status };
      const st = $('#status'); if (st) { st.className = `pill ${r.status}`; st.textContent = STATUS[r.status]; }
      stateEl.textContent = `Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      if (submit) {
        $('#submit').textContent = '📬 Turn in again';
        if (r.awarded) burst('📬', r.awarded, 'Project turned in!'); else { chime(true); toast('Turned in! Your teacher will take a look 👀'); }
      }
    } catch (e) { stateEl.textContent = '⚠️ Not saved'; toast(e.message); }
    finally { saving = false; }
  }
  $('#save').onclick = () => save(false);
  $('#submit').onclick = () => save(true);
  // the server judges the outputs, so hidden expected outputs never reach the browser
  snap.setTests(a.tests, async results => {
    if (!sub || snap.dirty()) await save(false); // results are stored on the submission
    const r = (await api('POST', `/api/assignments/${aid}/check`, { results, code: snap.code ? snap.code() : null })).results;
    hintBox && hintBox.reload(); // a new run may unlock the next hint
    return r;
  });
  const hintBox = a.test_count ? studentHints($('#hints'), aid) : null;
  const autosave = setInterval(() => { if (snap.dirty()) save(false); }, 45000);
  // the teacher can ask for the latest version (🔄 Sync in their review screen): save now, even without changes
  let syncing = false;
  const syncPoll = setInterval(async () => {
    if (syncing) return;
    syncing = true;
    try { const r = await api('GET', `/api/assignments/${aid}/sync`); if (r.save_request) { await save(false); toast('👀 Your teacher is looking at your project'); } }
    catch (_) {} finally { syncing = false; }
  }, 3000);
  const unguard = guardUnload(snap);
  cleanup = async () => { clearInterval(autosave); clearInterval(syncPoll); unguard(); if (snap.dirty()) await save(false); snap.stop(); };
}

// teacher editing the starter project
async function viewStarter(aid) {
  const data = await api('GET', `/api/assignments/${aid}`);
  const a = data.assignment, c = data.class;
  editorShell([{ label: c.name, href: `#/class/${c.id}/projects` }, { label: a.title, href: `#/assignment/${a.id}` }, { label: 'Starter project' }],
    `<span class="title">Starter for “${esc(a.title)}”</span>${modePill(a)}<span class="save-state" id="save-state">Students begin from this project.</span><div class="grow"></div>
     <button class="ghost sm" id="clear">Reset to blank</button><button class="good sm" id="save" disabled>💾 Save starter</button>`, null, editorName(a));
  const [snap, project] = await Promise.all([startSnap(modeOf(a)), api('GET', `/api/assignments/${aid}/project`)]);
  snap.load(project.xml, a.title);
  snap.setTests(a.tests, null, true);
  $('#save').disabled = false;
  $('#save').onclick = async () => {
    await api('PUT', `/api/assignments/${aid}`, { starter_xml: snap.xml() });
    snap.clean(); $('#save-state').textContent = '✅ Starter saved'; toast('Starter project saved');
  };
  const clr = $('#clear');
  clr.onclick = async () => {
    if (!clr.dataset.sure) { clr.dataset.sure = 1; clr.textContent = 'Click again to confirm'; return; }
    await api('PUT', `/api/assignments/${aid}`, { starter_xml: null }); snap.load(null, a.title); toast('Starter cleared');
    delete clr.dataset.sure; clr.textContent = 'Reset to blank';
  };
  const unguard = guardUnload(snap);
  cleanup = () => { unguard(); snap.stop(); };
}

// teacher reviewing a student's submission
async function viewReview(sid) {
  const data = await api('GET', `/api/submissions/${sid}`);
  const s = data.submission, a = data.assignment, c = data.class, st = data.student;
  const list = (await api('GET', `/api/assignments/${a.id}`)).submissions.filter(x => x.id);
  const idx = list.findIndex(x => x.id === s.id);
  const prev = list[idx - 1], next = list[idx + 1];
  let stars = s.stars || 0;
  editorShell([{ label: c.name, href: `#/class/${c.id}/projects` }, { label: a.title, href: `#/assignment/${a.id}` }, { label: st.name }],
    `${avatar(st.avatar, 32)}<span class="title">${esc(st.name)}</span><span class="pill ${s.status}">${STATUS[s.status]}</span>
     <span class="save-state" id="save-state">${s.submitted_at ? `Turned in ${ago(s.submitted_at)}` : `Last saved ${ago(s.updated_at)}`}</span><div class="grow"></div>
     <button class="ghost sm" id="sync" title="Ask ${esc(st.name)}'s open project to save now, then load the latest version">🔄 Sync</button>
     <button class="ghost sm" id="prev" ${prev ? '' : 'disabled'}>← ${prev ? esc(prev.name) : 'Prev'}</button>
     <button class="ghost sm" id="next" ${next ? '' : 'disabled'}>${next ? esc(next.name) : 'Next'} →</button>
     <button class="ghost sm" id="questions">💬 Chat<span id="chat-unread"></span></button>
     <button class="ghost sm" id="toggle">📝 Feedback</button>`,
    `<h3>Feedback for ${esc(st.name)}</h3>
     <label>Stars (each star = +1 point)</label><div class="stars">${[1, 2, 3].map(n => `<button type="button" data-star="${n}">★</button>`).join('')}</div>
     <label>Comment</label><textarea id="feedback" rows="6" placeholder="What went well? What could they try next?">${esc(s.feedback)}</textarea>
     <label style="display:flex;gap:8px;align-items:center;font-weight:700"><input type="checkbox" id="share" style="width:auto"> Share to the class story</label>
     <div class="error"></div>
     <button class="good" id="send" style="width:100%;justify-content:center;margin-top:12px">Send feedback</button>
     <div class="chat-card"><h3>💬 Chat with ${esc(st.name)}</h3><div id="chat"></div></div>
     <hr style="border:0;border-top:1px solid var(--line);margin:18px 0">
     <h3>Instructions</h3><p class="desc small">${esc(a.description) || '<span class="muted">None</span>'}</p>`, editorName(a));
  const paintStars = () => $$('[data-star]').forEach(b => b.classList.toggle('on', Number(b.dataset.star) <= stars));
  $$('[data-star]').forEach(b => b.onclick = () => { stars = stars === Number(b.dataset.star) ? 0 : Number(b.dataset.star); paintStars(); });
  paintStars();
  $('#toggle').onclick = () => $('#side').classList.toggle('collapsed');
  const chat = projectChat($('#chat'), a.id, { student: st.id, placeholder: `Reply to ${st.name}…`,
    onUnread: n => { const el = $('#chat-unread'); if (el) el.innerHTML = unreadBadge(n); } });
  $('#questions').onclick = () => chat.open();
  if (prev) $('#prev').onclick = () => go(`#/review/${prev.id}`);
  if (next) $('#next').onclick = () => go(`#/review/${next.id}`);
  $('#send').onclick = async () => {
    try {
      await api('POST', `/api/submissions/${sid}/review`, { stars, feedback: $('#feedback').value, share: $('#share').checked });
      if (stars - (s.stars || 0) > 0) burst('🏅', stars - (s.stars || 0), `Feedback sent to ${st.name}`); else toast('Feedback sent ✅');
      s.stars = stars;
      setTimeout(() => go(next ? `#/review/${next.id}` : `#/assignment/${a.id}`), 900);
    } catch (e) { formError($('#side'), e.message); }
  };
  const snap = await startSnap(modeOf(a));
  snap.load(s.xml, `${st.name} – ${a.title}`);
  snap.setTests(a.tests, null, true);
  cleanup = () => snap.stop();

  const syncBtn = $('#sync');
  syncBtn.onclick = async () => {
    syncBtn.disabled = true; syncBtn.textContent = `⏳ Asking ${st.name} to save…`;
    try {
      const r = await api('POST', `/api/submissions/${sid}/sync`);
      const changed = r.submission.xml !== s.xml;
      Object.assign(s, r.submission);
      if (changed) { snap.load(s.xml, `${st.name} – ${a.title}`); snap.setTests(a.tests, null, true); }
      const when = s.submitted_at && s.submitted_at >= s.updated_at ? `Turned in ${ago(s.submitted_at)}` : `Last saved ${ago(s.updated_at)}`;
      $('#save-state').textContent = r.synced ? `🔄 Synced just now` : when;
      toast(r.synced ? (changed ? `🔄 Loaded ${st.name}'s latest version` : `🔄 Up to date: ${st.name} has no new changes`)
        : r.online ? `${st.name}'s project didn't answer. Showing the last save (${ago(s.updated_at)}).`
        : `${st.name} doesn't have the project open. Showing the last save (${ago(s.updated_at)}).`, 3500);
    } catch (e) { toast(e.message); }
    finally { syncBtn.disabled = false; syncBtn.textContent = '🔄 Sync'; }
  };
}

// anyone in the class opening a project shared on the story
async function viewShared(pid) {
  const data = await api('GET', `/api/posts/${pid}`);
  editorShell([{ label: data.class.name, href: `#/class/${data.class.id}/story` }, { label: `${data.student_name} · ${data.assignment_title}` }],
    `<span class="title">🧩 ${esc(data.student_name)}'s “${esc(data.assignment_title)}”</span>
     <span class="save-state">Explore and remix freely — changes here aren't saved.</span>`, null, editorName(data));
  const snap = await startSnap(modeOf(data));
  snap.load(data.xml, `${data.student_name} – ${data.assignment_title}`);
  cleanup = () => snap.stop();
}

// ---------------- boot ----------------
(async function boot() {
  try { state.user = (await api('GET', '/api/me')).user; } catch (_) {}
  route();
})();
