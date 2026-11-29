const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const db = require('./db');
const insights = require('./insights');
const hints = require('./hints');
const bugs = require('./bugs');

const PORT = process.env.PORT || 3000;
const SNAP_DIR = process.env.SNAP_DIR || path.join(__dirname, '..', 'Snap-12.4.0');

if (!fs.existsSync(path.join(SNAP_DIR, 'src', 'gui.js'))) {
  console.error(`Snap! not found at ${SNAP_DIR}. Set SNAP_DIR to your Snap! folder.`);
  process.exit(1);
}
const JSLOGO_DIR = process.env.JSLOGO_DIR || path.join(__dirname, '..', 'jslogo-main');
if (!fs.existsSync(path.join(JSLOGO_DIR, 'logo.js'))) {
  console.error(`jslogo not found at ${JSLOGO_DIR}. Set JSLOGO_DIR to your jslogo folder (needed for Logo mode).`);
  process.exit(1);
}

// ---------- secrets & auth helpers ----------
const SECRET_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'secret');
const SECRET = process.env.SESSION_SECRET || (() => {
  if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString('hex'));
  return fs.readFileSync(SECRET_FILE, 'utf8').trim();
})();
const SESSION_DAYS = 30;

function sign(value) {
  return crypto.createHmac('sha256', SECRET).update(value).digest('base64url');
}
function makeToken(uid) {
  const payload = `${uid}.${Date.now() + SESSION_DAYS * 864e5}`;
  return `${payload}.${sign(payload)}`;
}
function readToken(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const payload = `${parts[0]}.${parts[1]}`;
  const expected = sign(payload);
  if (expected.length !== parts[2].length ||
      !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts[2]))) return null;
  if (Number(parts[1]) < Date.now()) return null;
  return Number(parts[0]);
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function checkPassword(pw, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newStudentCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!db.prepare('SELECT 1 FROM users WHERE login_code = ?').get(code)) return code;
  }
}
const randomAvatar = () => String(crypto.randomInt(1, 1e9));

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').filter(Boolean).map(c => {
    const i = c.indexOf('=');
    return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1).trim())];
  }));
}
function setSession(res, uid) {
  res.setHeader('Set-Cookie',
    `sd_session=${makeToken(uid)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
}

const publicUser = u => u && ({ id: u.id, role: u.role, name: u.name, email: u.email, avatar: u.avatar });

// ---------- app ----------
const app = express();
app.use(express.json({ limit: '25mb' })); // Snap! projects with costumes can be large

app.use((req, res, next) => {
  // the web app uses the session cookie; IDE plugins (PyCharm) send the same token as a Bearer header
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  const uid = readToken(bearer ? bearer[1] : parseCookies(req.headers.cookie).sd_session);
  req.user = uid ? db.prepare('SELECT * FROM users WHERE id = ?').get(uid) : null;
  next();
});

const wrap = fn => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
};
const fail = (status, message) => { const e = new Error(message); e.status = status; throw e; };
const needUser = req => req.user || fail(401, 'Please log in');
const needTeacher = req => { needUser(req); if (req.user.role !== 'teacher') fail(403, 'Teachers only'); return req.user; };
const MODES = ['game', 'terminal', 'logo', 'python'];
const modeOf = v => (MODES.includes(v) ? v : null);
// ---------- terminal-mode tests ----------
// Each test: { input: "line1\nline2", expected: "printed output", public: true|false }
function cleanTests(v) {
  if (!Array.isArray(v)) return null;
  const tests = v.slice(0, 50).map(t => ({
    input: typeof t?.input === 'string' ? t.input.slice(0, 5000) : '',
    expected: typeof t?.expected === 'string' ? t.expected.slice(0, 20000) : '',
    public: !!t?.public,
  }));
  return tests.length ? JSON.stringify(tests) : null;
}
const parseTests = a => { try { return JSON.parse(a.tests || 'null') || []; } catch (_) { return []; } };
// what a user may see: students never receive the expected output of private tests
function testsFor(user, a) {
  return parseTests(a).map((t, i) => (user.role === 'teacher' || t.public
    ? { id: i, ...t }
    : { id: i, input: t.input, public: false }));
}
// outputs match when they are equal line by line, ignoring trailing spaces and trailing blank lines
const normOut = s => String(s ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '');
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function classFor(req, classId, { teacherOnly = false } = {}) {
  const u = needUser(req);
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId) || fail(404, 'Class not found');
  if (u.role === 'teacher') {
    if (cls.teacher_id !== u.id) fail(403, 'Not your class');
  } else {
    if (teacherOnly) fail(403, 'Teachers only');
    if (!db.prepare('SELECT 1 FROM enrollments WHERE class_id = ? AND student_id = ?').get(cls.id, u.id)) fail(403, 'Not in this class');
  }
  return cls;
}

const DEFAULT_BEHAVIORS = [
  ['Problem solving', 1, '🧩'], ['Creativity', 1, '💡'], ['Helping others', 1, '🤝'],
  ['Bug hunter', 1, '🐞'], ['On task', 1, '🎯'], ['Above and beyond', 2, '🚀'],
  ['Off task', -1, '💤'], ['Disrupting', -1, '📢'],
];

function awardPoints(classId, studentId, label, icon, pts, source = 'behavior') {
  db.prepare('INSERT INTO points (class_id, student_id, label, icon, points, source) VALUES (?,?,?,?,?,?)')
    .run(classId, studentId, label, icon, pts, source);
}

// ---------- auth ----------
app.post('/api/auth/register', wrap((req, res) => {
  const name = str(req.body.name, 80), email = str(req.body.email, 120).toLowerCase(), pw = req.body.password || '';
  if (!name || !email.includes('@') || pw.length < 6) fail(400, 'Name, valid email and a 6+ character password are required');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) fail(409, 'That email is already registered');
  const r = db.prepare("INSERT INTO users (role, name, email, pass_hash, avatar) VALUES ('teacher',?,?,?,?)")
    .run(name, email, hashPassword(pw), randomAvatar());
  setSession(res, r.lastInsertRowid);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid)) });
}));

app.post('/api/auth/login', wrap((req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE email = ? AND role = 'teacher'").get(str(req.body.email, 120).toLowerCase());
  if (!u || !checkPassword(req.body.password || '', u.pass_hash)) fail(401, 'Wrong email or password');
  setSession(res, u.id);
  // the teacher's ACP agent (acp/snapdojo-agent.js) asks for a Bearer token, like the PyCharm plugin does for students
  res.json({ user: publicUser(u), ...(req.body.wantToken ? { token: makeToken(u.id) } : {}) });
}));

app.post('/api/auth/student', wrap((req, res) => {
  const code = str(req.body.code, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const u = db.prepare("SELECT * FROM users WHERE login_code = ? AND role = 'student'").get(code);
  if (!u) fail(401, "That code doesn't match any student");
  setSession(res, u.id);
  // IDE plugins ask for the token in the body (they keep it in the IDE's password safe)
  res.json({ user: publicUser(u), ...(req.body.wantToken ? { token: makeToken(u.id) } : {}) });
}));

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'sd_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => res.json({ user: publicUser(req.user) }));

app.post('/api/me/avatar', wrap((req, res) => {
  const u = needUser(req);
  // a random seed, or a character from the maker (see public/avatar.js)
  const avatar = String(req.body.avatar);
  if (!/^(\d{1,10}|m1(\.\d{1,2}){8})$/.test(avatar)) fail(400, 'Unknown avatar');
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(avatar, u.id);
  res.json({ avatar });
}));

// ---------- classes ----------
app.get('/api/classes', wrap((req, res) => {
  const u = needUser(req);
  const rows = u.role === 'teacher'
    ? db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id) AS student_count,
                    (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) AS assignment_count
                  FROM classes c WHERE teacher_id = ? ORDER BY c.created_at DESC`).all(u.id)
    : db.prepare(`SELECT c.*, t.name AS teacher_name,
                    (SELECT COALESCE(SUM(points),0) FROM points p WHERE p.class_id = c.id AND p.student_id = ?) AS my_points
                  FROM classes c JOIN enrollments e ON e.class_id = c.id JOIN users t ON t.id = c.teacher_id
                  WHERE e.student_id = ? ORDER BY c.name`).all(u.id, u.id);
  res.json({ classes: rows });
}));

app.post('/api/classes', wrap((req, res) => {
  const u = needTeacher(req);
  const name = str(req.body.name, 80) || fail(400, 'Class name required');
  const color = /^#[0-9a-f]{6}$/i.test(req.body.color) ? req.body.color : '#8a24b8';
  const r = db.prepare('INSERT INTO classes (teacher_id, name, color) VALUES (?,?,?)').run(u.id, name, color);
  const ins = db.prepare('INSERT INTO behaviors (class_id, name, points, icon) VALUES (?,?,?,?)');
  for (const [n, p, i] of DEFAULT_BEHAVIORS) ins.run(r.lastInsertRowid, n, p, i);
  res.json({ id: Number(r.lastInsertRowid) });
}));

app.patch('/api/classes/:id', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  const name = str(req.body.name, 80) || cls.name;
  const color = /^#[0-9a-f]{6}$/i.test(req.body.color) ? req.body.color : cls.color;
  db.prepare('UPDATE classes SET name = ?, color = ? WHERE id = ?').run(name, color, cls.id);
  res.json({ ok: true });
}));

app.delete('/api/classes/:id', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  db.prepare('DELETE FROM classes WHERE id = ?').run(cls.id);
  res.json({ ok: true });
}));

app.get('/api/classes/:id', wrap((req, res) => {
  const cls = classFor(req, req.params.id);
  const isTeacher = req.user.role === 'teacher';
  const students = db.prepare(`
    SELECT u.id, u.name, u.avatar, ${isTeacher ? 'u.login_code,' : ''}
      COALESCE((SELECT SUM(points) FROM points p WHERE p.class_id = ? AND p.student_id = u.id), 0) AS points
    FROM users u JOIN enrollments e ON e.student_id = u.id WHERE e.class_id = ? ORDER BY u.name COLLATE NOCASE`).all(cls.id, cls.id);
  const behaviors = db.prepare('SELECT * FROM behaviors WHERE class_id = ? ORDER BY points DESC, id').all(cls.id);
  const assignments = db.prepare(`
    SELECT a.id, a.title, a.description, a.reward, a.due_date, a.created_at, a.mode,
      (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status != 'draft') AS submitted_count,
      (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status = 'submitted') AS to_review
      , (SELECT COUNT(*) FROM messages m WHERE m.assignment_id = a.id AND m.read_at IS NULL AND m.sender_id != ${Number(req.user.id)}
          ${isTeacher ? '' : `AND m.student_id = ${Number(req.user.id)}`}) AS unread
      ${isTeacher ? '' : `, (SELECT status FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ${Number(req.user.id)}) AS my_status`}
    FROM assignments a WHERE a.class_id = ? ORDER BY a.created_at DESC`).all(cls.id);
  const teacher = db.prepare('SELECT name, avatar FROM users WHERE id = ?').get(cls.teacher_id);
  res.json({ class: cls, teacher, students, behaviors, assignments });
}));

// students
app.post('/api/classes/:id/students', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  const names = (Array.isArray(req.body.names) ? req.body.names : [req.body.name])
    .map(n => str(n, 60)).filter(Boolean).slice(0, 100);
  if (!names.length) fail(400, 'Student name required');
  const created = [];
  db.exec('BEGIN');
  try {
    for (const name of names) {
      const code = newStudentCode();
      const r = db.prepare("INSERT INTO users (role, name, login_code, avatar) VALUES ('student',?,?,?)").run(name, code, randomAvatar());
      db.prepare('INSERT INTO enrollments (class_id, student_id) VALUES (?,?)').run(cls.id, r.lastInsertRowid);
      created.push({ id: Number(r.lastInsertRowid), name, login_code: code });
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ students: created });
}));

function studentInClass(cls, sid) {
  return db.prepare("SELECT u.* FROM users u JOIN enrollments e ON e.student_id = u.id WHERE e.class_id = ? AND u.id = ?").get(cls.id, sid)
    || fail(404, 'Student not in class');
}

app.patch('/api/classes/:id/students/:sid', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  const s = studentInClass(cls, req.params.sid);
  if (req.body.resetCode) db.prepare('UPDATE users SET login_code = ? WHERE id = ?').run(newStudentCode(), s.id);
  if (str(req.body.name)) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(str(req.body.name, 60), s.id);
  res.json({ ok: true });
}));

app.delete('/api/classes/:id/students/:sid', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  const s = studentInClass(cls, req.params.sid);
  db.prepare('DELETE FROM enrollments WHERE class_id = ? AND student_id = ?').run(cls.id, s.id);
  // a student account that belongs to no class anymore is removed entirely
  if (!db.prepare('SELECT 1 FROM enrollments WHERE student_id = ?').get(s.id)) db.prepare('DELETE FROM users WHERE id = ?').run(s.id);
  res.json({ ok: true });
}));

// behaviors
app.post('/api/classes/:id/behaviors', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  const name = str(req.body.name, 40) || fail(400, 'Name required');
  const pts = Math.max(-5, Math.min(5, parseInt(req.body.points, 10) || 1));
  const icon = str(req.body.icon, 8) || (pts > 0 ? '⭐' : '⚠️');
  const r = db.prepare('INSERT INTO behaviors (class_id, name, points, icon) VALUES (?,?,?,?)').run(cls.id, name, pts, icon);
  res.json({ id: Number(r.lastInsertRowid) });
}));

app.delete('/api/classes/:id/behaviors/:bid', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  db.prepare('DELETE FROM behaviors WHERE id = ? AND class_id = ?').run(req.params.bid, cls.id);
  res.json({ ok: true });
}));

// points
app.post('/api/classes/:id/points', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  const b = db.prepare('SELECT * FROM behaviors WHERE id = ? AND class_id = ?').get(req.body.behaviorId, cls.id) || fail(404, 'Behavior not found');
  const ids = (Array.isArray(req.body.studentIds) ? req.body.studentIds : []).map(Number);
  if (!ids.length) fail(400, 'Pick at least one student');
  for (const sid of ids) { studentInClass(cls, sid); awardPoints(cls.id, sid, b.name, b.icon, b.points); }
  res.json({ ok: true, behavior: b, count: ids.length });
}));

app.get('/api/classes/:id/points', wrap((req, res) => {
  const cls = classFor(req, req.params.id);
  let sid = req.user.role === 'student' ? req.user.id : Number(req.query.student) || null;
  const rows = sid
    ? db.prepare('SELECT p.*, u.name AS student_name FROM points p JOIN users u ON u.id = p.student_id WHERE class_id = ? AND student_id = ? ORDER BY p.id DESC LIMIT 100').all(cls.id, sid)
    : db.prepare('SELECT p.*, u.name AS student_name FROM points p JOIN users u ON u.id = p.student_id WHERE class_id = ? ORDER BY p.id DESC LIMIT 100').all(cls.id);
  res.json({ points: rows });
}));

app.delete('/api/classes/:id/points/:pid', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  db.prepare('DELETE FROM points WHERE id = ? AND class_id = ?').run(req.params.pid, cls.id);
  res.json({ ok: true });
}));

// class story
app.get('/api/classes/:id/posts', wrap((req, res) => {
  const cls = classFor(req, req.params.id);
  const posts = db.prepare(`
    SELECT p.id, p.text, p.created_at, p.submission_id, u.name AS author_name, u.avatar AS author_avatar, u.role AS author_role,
      s.thumbnail, a.title AS assignment_title, su.name AS student_name
    FROM posts p JOIN users u ON u.id = p.author_id
    LEFT JOIN submissions s ON s.id = p.submission_id
    LEFT JOIN assignments a ON a.id = s.assignment_id
    LEFT JOIN users su ON su.id = s.student_id
    WHERE p.class_id = ? ORDER BY p.id DESC LIMIT 50`).all(cls.id);
  res.json({ posts });
}));

app.post('/api/classes/:id/posts', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  const text = str(req.body.text, 2000) || fail(400, 'Write something first');
  db.prepare('INSERT INTO posts (class_id, author_id, text) VALUES (?,?,?)').run(cls.id, req.user.id, text);
  res.json({ ok: true });
}));

app.delete('/api/classes/:id/posts/:pid', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  db.prepare('DELETE FROM posts WHERE id = ? AND class_id = ?').run(req.params.pid, cls.id);
  res.json({ ok: true });
}));

// a project shared on the class story can be opened by anyone in the class
app.get('/api/posts/:pid', wrap((req, res) => {
  const p = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.pid) || fail(404, 'Post not found');
  const cls = classFor(req, p.class_id);
  if (!p.submission_id) fail(404, 'This post has no project');
  const row = db.prepare(`SELECT s.xml, a.title AS assignment_title, a.mode, u.name AS student_name FROM submissions s
    JOIN assignments a ON a.id = s.assignment_id JOIN users u ON u.id = s.student_id WHERE s.id = ?`).get(p.submission_id)
    || fail(404, 'Project no longer exists');
  res.json({ ...row, class: { id: cls.id, name: cls.name } });
}));

// ---------- assignments ----------
const hintLevel = (v, def) => (v === undefined || v === null || v === '' ? def : Math.max(0, Math.min(3, parseInt(v, 10) || 0)));
function assignmentFor(req, aid, opts) {
  const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(aid) || fail(404, 'Assignment not found');
  const cls = classFor(req, a.class_id, opts);
  return { a, cls };
}

app.post('/api/classes/:id/assignments', wrap((req, res) => {
  const cls = classFor(req, req.params.id, { teacherOnly: true });
  const title = str(req.body.title, 120) || fail(400, 'Title required');
  const r = db.prepare('INSERT INTO assignments (class_id, title, description, starter_xml, reward, due_date, mode, tests, hint_level) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(cls.id, title, str(req.body.description, 5000), typeof req.body.starter_xml === 'string' ? req.body.starter_xml : null,
      Math.max(0, Math.min(10, parseInt(req.body.reward, 10) || 0)), str(req.body.due_date, 10) || null, modeOf(req.body.mode) || 'game',
      cleanTests(req.body.tests), hintLevel(req.body.hint_level, hints.DEFAULT_LEVEL));
  res.json({ id: Number(r.lastInsertRowid) });
}));

app.put('/api/assignments/:aid', wrap((req, res) => {
  const { a } = assignmentFor(req, req.params.aid, { teacherOnly: true });
  db.prepare('UPDATE assignments SET title = ?, description = ?, starter_xml = ?, reward = ?, due_date = ?, mode = ?, tests = ?, hint_level = ? WHERE id = ?').run(
    str(req.body.title, 120) || a.title,
    typeof req.body.description === 'string' ? str(req.body.description, 5000) : a.description,
    req.body.starter_xml === undefined ? a.starter_xml : (req.body.starter_xml || null),
    req.body.reward === undefined ? a.reward : Math.max(0, Math.min(10, parseInt(req.body.reward, 10) || 0)),
    req.body.due_date === undefined ? a.due_date : (str(req.body.due_date, 10) || null),
    modeOf(req.body.mode) || a.mode,
    req.body.tests === undefined ? a.tests : cleanTests(req.body.tests),
    hintLevel(req.body.hint_level, a.hint_level),
    a.id);
  res.json({ ok: true });
}));

app.delete('/api/assignments/:aid', wrap((req, res) => {
  const { a } = assignmentFor(req, req.params.aid, { teacherOnly: true });
  db.prepare('DELETE FROM assignments WHERE id = ?').run(a.id);
  res.json({ ok: true });
}));

app.get('/api/assignments/:aid', wrap((req, res) => {
  const { a, cls } = assignmentFor(req, req.params.aid);
  const tests = testsFor(req.user, a);
  const bugHunt = bugs.variantsOf(a).length > 0; // solution and planted bugs are teacher-only: never sent here
  const base = { assignment: { ...a, has_starter: !!a.starter_xml, starter_xml: undefined, solution: undefined, bug_variants: undefined, bug_hunt: bugHunt, tests,
    test_count: tests.length, public_test_count: tests.filter(t => t.public).length }, class: { id: cls.id, name: cls.name, color: cls.color } };
  if (req.user.role === 'teacher') {
    const submissions = db.prepare(`
      SELECT u.id AS student_id, u.name, u.avatar, s.id, s.status, s.stars, s.feedback, s.thumbnail, s.updated_at, s.submitted_at,
        s.tests_passed, s.tests_total,
        (SELECT COUNT(*) FROM messages m WHERE m.assignment_id = ? AND m.student_id = u.id) AS messages,
        (SELECT COUNT(*) FROM messages m WHERE m.assignment_id = ? AND m.student_id = u.id AND m.sender_id = u.id AND m.read_at IS NULL) AS unread
      FROM enrollments e JOIN users u ON u.id = e.student_id
      LEFT JOIN submissions s ON s.student_id = u.id AND s.assignment_id = ?
      WHERE e.class_id = ? ORDER BY u.name COLLATE NOCASE`).all(a.id, a.id, a.id, cls.id);
    res.json({ ...base, submissions });
  } else {
    const mine = db.prepare('SELECT id, status, stars, feedback, updated_at, submitted_at, tests_passed, tests_total FROM submissions WHERE assignment_id = ? AND student_id = ?').get(a.id, req.user.id);
    res.json({ ...base, submission: mine || null });
  }
}));

// project XML that should be loaded into Snap! for this user
app.get('/api/assignments/:aid/project', wrap((req, res) => {
  const { a } = assignmentFor(req, req.params.aid);
  let xml = a.starter_xml;
  if (req.user.role === 'student') {
    const s = db.prepare('SELECT xml FROM submissions WHERE assignment_id = ? AND student_id = ?').get(a.id, req.user.id);
    if (s && s.xml) xml = s.xml;
    else { const v = bugs.variantFor(a, req.user.id); if (v) xml = v.code; } // bug hunt: start from their planted bug
  }
  res.json({ xml: xml || null });
}));

app.put('/api/assignments/:aid/submission', wrap((req, res) => {
  const { a, cls } = assignmentFor(req, req.params.aid);
  if (req.user.role !== 'student') fail(403, 'Only students submit work');
  const xml = typeof req.body.xml === 'string' ? req.body.xml : fail(400, 'Missing project');
  const thumb = typeof req.body.thumbnail === 'string' && req.body.thumbnail.startsWith('data:image/') ? req.body.thumbnail : null;
  const submit = !!req.body.submit;
  const existing = db.prepare('SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?').get(a.id, req.user.id);
  let status = existing ? existing.status : 'draft';
  if (submit) status = 'submitted';
  else if (status === 'reviewed') status = 'reviewed'; // keep reviewed state on plain saves
  if (existing) {
    db.prepare(`UPDATE submissions SET xml = ?, thumbnail = COALESCE(?, thumbnail), status = ?, updated_at = unixepoch(),
      submitted_at = CASE WHEN ? THEN unixepoch() ELSE submitted_at END WHERE id = ?`).run(xml, thumb, status, submit ? 1 : 0, existing.id);
  } else {
    db.prepare(`INSERT INTO submissions (assignment_id, student_id, xml, thumbnail, status, submitted_at) VALUES (?,?,?,?,?,?)`)
      .run(a.id, req.user.id, xml, thumb, status, submit ? Math.floor(Date.now() / 1000) : null);
  }
  liveSync.saved(a.id, req.user.id);
  let awarded = 0;
  if (submit && a.reward > 0 && !(existing && existing.submitted_at)) {
    awardPoints(cls.id, req.user.id, `Turned in “${a.title}”`, '📬', a.reward, 'submission');
    awarded = a.reward;
  }
  res.json({ ok: true, status, awarded });
}));

// check program outputs against the tests (expected outputs of private tests never leave the server)
app.post('/api/assignments/:aid/check', wrap((req, res) => {
  const { a } = assignmentFor(req, req.params.aid);
  const tests = parseTests(a);
  const outputs = Array.isArray(req.body.results) ? req.body.results : [];
  const seen = new Set();
  const judged = outputs
    .filter(r => r && Number.isInteger(r.id) && tests[r.id] && !seen.has(r.id) && seen.add(r.id))
    .map(r => ({ id: r.id, pass: !r.error && normOut(r.output) === normOut(tests[r.id].expected),
      output: clip(r.output, 2000), error: clip(r.error, 1000) }));
  const results = judged.map(({ id, pass }) => ({ id, pass }));
  if (req.user.role === 'student' && judged.length) {
    const passed = results.filter(r => r.pass).length;
    const full = judged.length === tests.length;
    // a full run is remembered on their submission (shown to the teacher)
    if (full) db.prepare('UPDATE submissions SET tests_passed = ?, tests_total = ? WHERE assignment_id = ? AND student_id = ?')
      .run(passed, tests.length, a.id, req.user.id);
    recordAttempt(a, req.user.id, judged, passed, full, req.body.code);
  }
  res.json({ results });
}));

// ---------- attempt history (input for class insights) ----------
const clip = (v, max) => (v == null ? '' : String(v)).slice(0, max);
const MAX_CODE = 200_000;

function snapshotCode(code) {
  if (!code) return null;
  const hash = crypto.createHash('sha256').update(code).digest('hex');
  db.prepare('INSERT OR IGNORE INTO code_snapshots (hash, code) VALUES (?,?)').run(hash, code);
  return hash;
}

// The code a run was made with. Clients save the project right before checking, so the submission is current.
// Snap! terminal projects are XML; their client also sends the readable Python-style view, which we prefer.
function attemptCode(a, studentId, clientCode) {
  if (a.mode === 'terminal' && typeof clientCode === 'string' && clientCode.trim()) return clientCode.slice(0, MAX_CODE);
  const s = db.prepare('SELECT xml FROM submissions WHERE assignment_id = ? AND student_id = ?').get(a.id, studentId);
  return s && s.xml ? s.xml.slice(0, MAX_CODE) : null;
}

function recordAttempt(a, studentId, judged, passed, full, clientCode) {
  try {
    const hash = snapshotCode(attemptCode(a, studentId, clientCode));
    db.prepare('INSERT INTO attempts (assignment_id, student_id, code_hash, passed, total, full_run, results) VALUES (?,?,?,?,?,?,?)')
      .run(a.id, studentId, hash, passed, judged.length, full ? 1 : 0, JSON.stringify(judged));
  } catch (e) { console.error('Could not record attempt:', e.message); } // never break the student's test run
}

// teacher: per-student summary + timeline of attempts (without code) for one assignment
app.get('/api/assignments/:aid/attempts', wrap((req, res) => {
  const { a, cls } = assignmentFor(req, req.params.aid, { teacherOnly: true });
  const sid = req.query.student ? parseInt(req.query.student, 10) : null;
  const rows = db.prepare(`
    SELECT t.id, t.student_id, u.name, t.passed, t.total, t.full_run, t.results, t.code_hash, t.created_at
    FROM attempts t JOIN users u ON u.id = t.student_id
    JOIN enrollments e ON e.student_id = t.student_id AND e.class_id = ?
    WHERE t.assignment_id = ? AND (? IS NULL OR t.student_id = ?)
    ORDER BY t.created_at, t.id`).all(cls.id, a.id, sid, sid);
  const attempts = rows.map(r => ({ ...r, full_run: !!r.full_run, results: JSON.parse(r.results) }));
  const students = {};
  for (const t of attempts) {
    const s = students[t.student_id] ||= { student_id: t.student_id, name: t.name, attempts: 0, code_versions: new Set(),
      first_at: t.created_at, last_at: t.created_at, best_passed: 0, last_passed: null, total: null, solved_at: null };
    s.attempts++; s.last_at = t.created_at;
    if (t.code_hash) s.code_versions.add(t.code_hash);
    if (t.full_run) {
      s.last_passed = t.passed; s.total = t.total; s.best_passed = Math.max(s.best_passed, t.passed);
      if (t.passed === t.total && !s.solved_at) s.solved_at = t.created_at;
    }
  }
  res.json({
    assignment: { id: a.id, title: a.title, mode: a.mode, test_count: parseTests(a).length },
    students: Object.values(students).map(s => ({ ...s, code_versions: s.code_versions.size })),
    attempts,
  });
}));

// ---------- bug hunt (teacher) ----------
const pyBugHunt = req => {
  const r = assignmentFor(req, req.params.aid, { teacherOnly: true });
  if (r.a.mode !== 'python') fail(400, 'Bug hunts are for Python projects');
  return r;
};
app.get('/api/assignments/:aid/bugs', wrap((req, res) => {
  const { a, cls } = pyBugHunt(req);
  const students = db.prepare(`SELECT u.id, u.name, u.avatar FROM users u JOIN enrollments e ON e.student_id = u.id
    WHERE e.class_id = ? ORDER BY u.name COLLATE NOCASE`).all(cls.id).map(s => ({ ...s, bug: bugs.variantIndex(a, s.id) }));
  res.json({ ...bugs.teacherInfo(a), starter: a.starter_xml || '', students, ai: insights.aiAvailable() });
}));
app.post('/api/assignments/:aid/bugs/propose', wrap(async (req, res) => {
  const { a } = pyBugHunt(req);
  res.json({ variants: await bugs.propose(a, { solution: String(req.body.solution || ''), concept: str(req.body.concept, 200),
    count: req.body.count, difficulty: req.body.difficulty }) });
}));
// run code against the project's tests: {code, reference?} -> verdict with warnings (reference = the working solution)
app.post('/api/assignments/:aid/bugs/check', wrap(async (req, res) => {
  const { a } = pyBugHunt(req);
  const tests = bugs.parseTests(a);
  if (!tests.length) fail(400, 'This project has no tests');
  const code = typeof req.body.code === 'string' ? req.body.code.slice(0, 50000) : fail(400, 'Missing code');
  const ref = typeof req.body.reference === 'string' ? req.body.reference : (a.solution || '');
  res.json(await bugs.verify(code, ref, tests));
}));
app.put('/api/assignments/:aid/bugs', wrap((req, res) => {
  const { a } = pyBugHunt(req);
  res.json({ variants: bugs.save(a, { solution: req.body.solution, variants: req.body.variants, spread: !!req.body.spread }) });
}));

// ---------- hints ----------
// student: their hints + whether the next one is unlocked; teacher: every hint given in the class
app.get('/api/assignments/:aid/hints', wrap((req, res) => {
  const { a } = assignmentFor(req, req.params.aid);
  if (req.user.role === 'teacher') return res.json({ hint_level: a.hint_level, levels: hints.LEVELS, hints: hints.forTeacher(a) });
  res.json(hints.forStudent(a, req.user.id));
}));

app.post('/api/assignments/:aid/hint', wrap(async (req, res) => {
  const { a } = assignmentFor(req, req.params.aid);
  if (req.user.role !== 'student') fail(403, 'Only students ask for hints');
  const hint = await hints.request(a, req.user.id);
  res.json({ hint, ...hints.forStudent(a, req.user.id) });
}));

app.post('/api/hints/:id/rate', wrap((req, res) => {
  if (needUser(req).role !== 'student') fail(403, 'Only students rate hints');
  hints.rate(Number(req.params.id), req.user.id, typeof req.body.helpful === 'boolean' ? req.body.helpful : null);
  res.json({ ok: true });
}));

// ---------- class pulse (teacher) ----------
app.get('/api/assignments/:aid/pulse', wrap((req, res) => {
  const { a, cls } = assignmentFor(req, req.params.aid, { teacherOnly: true });
  const { students, tests, last_attempt_id } = insights.pulse(a, cls.id);
  const insight = insights.latestInsight(a.id);
  const newRuns = insight ? db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE assignment_id = ? AND id > ?').get(a.id, insight.last_attempt_id).n : null;
  res.json({ assignment: { id: a.id, title: a.title, mode: a.mode }, class: { id: cls.id, name: cls.name },
    students, tests, last_attempt_id, insight, new_runs_since_insight: newRuns, ai: insights.aiAvailable() });
}));

app.post('/api/assignments/:aid/pulse/analyze', wrap(async (req, res) => {
  const { a, cls } = assignmentFor(req, req.params.aid, { teacherOnly: true });
  res.json({ insight: await insights.analyze(a, cls.id) });
}));

app.post('/api/insights/:id/verdict', wrap((req, res) => {
  const row = db.prepare('SELECT id, assignment_id FROM insights WHERE id = ?').get(req.params.id) || fail(404, 'Analysis not found');
  assignmentFor(req, row.assignment_id, { teacherOnly: true });
  const verdict = ['agree', 'disagree'].includes(req.body.verdict) ? req.body.verdict : null;
  insights.setVerdict(row.id, Number(req.body.group), verdict) || fail(400, 'No such group');
  res.json({ ok: true, verdict });
}));

// teacher: one attempt with its code
app.get('/api/attempts/:id', wrap((req, res) => {
  const t = db.prepare(`SELECT t.*, c.code FROM attempts t LEFT JOIN code_snapshots c ON c.hash = t.code_hash WHERE t.id = ?`)
    .get(req.params.id) || fail(404, 'Attempt not found');
  assignmentFor(req, t.assignment_id, { teacherOnly: true });
  res.json({ ...t, full_run: !!t.full_run, results: JSON.parse(t.results) });
}));

// ---------- submissions (teacher review) ----------
function submissionFor(req, sid) {
  const s = db.prepare('SELECT * FROM submissions WHERE id = ?').get(sid) || fail(404, 'Submission not found');
  const { a, cls } = assignmentFor(req, s.assignment_id);
  if (req.user.role === 'student' && s.student_id !== req.user.id) fail(403, 'Not your work');
  return { s, a, cls };
}

app.get('/api/submissions/:sid', wrap((req, res) => {
  const { s, a, cls } = submissionFor(req, req.params.sid);
  const student = db.prepare('SELECT id, name, avatar FROM users WHERE id = ?').get(s.student_id);
  res.json({ submission: s, assignment: { id: a.id, title: a.title, description: a.description, mode: a.mode, tests: testsFor(req.user, a) }, class: { id: cls.id, name: cls.name, color: cls.color }, student });
}));

// ---------- live sync: the teacher asks a student's open project to save now ----------
// Students' open projects poll GET /api/assignments/:aid/sync every few seconds (web: 3 s, PyCharm: 4 s); that also tells
// us who is online. POST /api/submissions/:sid/sync raises a save request and waits (up to 10 s) for the student's save.
const liveSync = (() => {
  const seen = new Map();      // "aid:studentId" -> last poll (ms)
  const requests = new Map();  // "aid:studentId" -> pending request id
  const waiters = new Map();   // "aid:studentId" -> [resolve]
  let seq = 0;
  const key = (aid, sid) => `${aid}:${sid}`;
  return {
    ONLINE_MS: 12000,
    poll(aid, sid) { seen.set(key(aid, sid), Date.now()); return requests.get(key(aid, sid)) || null; },
    online(aid, sid) { return Date.now() - (seen.get(key(aid, sid)) || 0) < this.ONLINE_MS; },
    // resolves true when the student saves, false after the timeout
    request(aid, sid, timeoutMs = 10000) {
      const k = key(aid, sid);
      requests.set(k, ++seq);
      return new Promise(resolve => {
        const done = ok => { clearTimeout(t); const w = (waiters.get(k) || []).filter(f => f !== done); w.length ? waiters.set(k, w) : waiters.delete(k); resolve(ok); };
        const t = setTimeout(() => { done(false); if (!waiters.has(k)) requests.delete(k); }, timeoutMs);
        waiters.set(k, [...(waiters.get(k) || []), done]);
      });
    },
    saved(aid, sid) {
      const k = key(aid, sid);
      requests.delete(k);
      (waiters.get(k) || []).slice().forEach(f => f(true));
    },
  };
})();

app.get('/api/assignments/:aid/sync', wrap((req, res) => {
  const { a } = assignmentFor(req, req.params.aid);
  if (req.user.role !== 'student') return res.json({ save_request: null });
  res.json({ save_request: liveSync.poll(a.id, req.user.id) });
}));

app.post('/api/submissions/:sid/sync', wrap(async (req, res) => {
  needTeacher(req);
  const { s } = submissionFor(req, req.params.sid);
  const online = liveSync.online(s.assignment_id, s.student_id);
  const synced = online ? await liveSync.request(s.assignment_id, s.student_id) : false;
  const fresh = db.prepare('SELECT id, xml, status, updated_at, submitted_at, tests_passed, tests_total FROM submissions WHERE id = ?').get(s.id);
  res.json({ synced, online, submission: fresh });
}));

app.post('/api/submissions/:sid/review', wrap((req, res) => {
  needTeacher(req);
  const { s, a, cls } = submissionFor(req, req.params.sid);
  const stars = Math.max(0, Math.min(3, parseInt(req.body.stars, 10) || 0));
  const feedback = str(req.body.feedback, 3000);
  db.prepare("UPDATE submissions SET status = 'reviewed', stars = ?, feedback = ? WHERE id = ?").run(stars, feedback, s.id);
  const newStars = stars - (s.stars || 0); // only award the difference on re-review
  if (newStars !== 0) awardPoints(cls.id, s.student_id, `${'⭐'.repeat(stars) || 'Review'} on “${a.title}”`, '🏅', newStars, 'review');
  if (req.body.share) {
    const student = db.prepare('SELECT name FROM users WHERE id = ?').get(s.student_id);
    const text = str(req.body.shareText, 2000) || `Check out ${student.name}'s project for “${a.title}”! 🎉`;
    db.prepare('INSERT INTO posts (class_id, author_id, text, submission_id) VALUES (?,?,?,?)').run(cls.id, req.user.id, text, s.id);
  }
  res.json({ ok: true });
}));

// ---------- project chat: a student asks, the teacher answers ----------
// Students only ever reach their own thread; the teacher picks one with ?student=<id>.
function threadFor(req) {
  const { a, cls } = assignmentFor(req, req.params.aid);
  if (req.user.role === 'student') return { a, studentId: req.user.id };
  const e = db.prepare('SELECT student_id FROM enrollments WHERE class_id = ? AND student_id = ?')
    .get(cls.id, Number(req.query.student) || 0) || fail(404, 'Student not found in this class');
  return { a, studentId: e.student_id };
}

// ?read=1 marks the other side's messages as seen (sent only while the chat is on screen)
app.get('/api/assignments/:aid/messages', wrap((req, res) => {
  const { a, studentId } = threadFor(req);
  const rows = db.prepare(`SELECT m.id, m.sender_id, m.text, m.created_at, m.read_at, u.name AS sender
    FROM messages m JOIN users u ON u.id = m.sender_id
    WHERE m.assignment_id = ? AND m.student_id = ? ORDER BY m.id`).all(a.id, studentId);
  const unread = rows.filter(m => m.sender_id !== req.user.id && !m.read_at);
  if (req.query.read === '1' && unread.length) {
    db.prepare('UPDATE messages SET read_at = unixepoch() WHERE assignment_id = ? AND student_id = ? AND sender_id != ? AND read_at IS NULL')
      .run(a.id, studentId, req.user.id);
  }
  res.json({ unread: req.query.read === '1' ? 0 : unread.length,
    messages: rows.map(m => ({ id: m.id, mine: m.sender_id === req.user.id, sender: m.sender, text: m.text, created_at: m.created_at })) });
}));

app.post('/api/assignments/:aid/messages', wrap((req, res) => {
  const { a, studentId } = threadFor(req);
  const text = str(req.body.text, 1000) || fail(400, 'Write a message first');
  db.prepare('INSERT INTO messages (assignment_id, student_id, sender_id, text) VALUES (?,?,?,?)').run(a.id, studentId, req.user.id, text);
  res.json({ ok: true });
}));

// ---------- static ----------
app.use('/snap', express.static(SNAP_DIR, { index: false }));
app.use('/jslogo', express.static(JSLOGO_DIR, { index: false }));
// Python in the browser (py-worker.js), served from here so it works without internet access
app.use('/pyodide', express.static(path.dirname(require.resolve('pyodide/package.json')), { index: false }));
app.use(express.static(path.join(__dirname, 'public')));
app.get(/^\/(?!api|snap|jslogo|pyodide).*/, (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`SnapDojo running at http://localhost:${PORT}`));
