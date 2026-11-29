// SQLite persistence using Node's built-in driver (no native deps).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'snapdojo.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY,
  role        TEXT NOT NULL CHECK (role IN ('teacher','student')),
  name        TEXT NOT NULL,
  email       TEXT UNIQUE,
  pass_hash   TEXT,
  login_code  TEXT UNIQUE,
  avatar      TEXT NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS classes (
  id          INTEGER PRIMARY KEY,
  teacher_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  color       TEXT NOT NULL DEFAULT '#8a24b8',
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS enrollments (
  class_id    INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  student_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (class_id, student_id)
);
CREATE TABLE IF NOT EXISTS behaviors (
  id          INTEGER PRIMARY KEY,
  class_id    INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  points      INTEGER NOT NULL,
  icon        TEXT NOT NULL DEFAULT '⭐'
);
CREATE TABLE IF NOT EXISTS points (
  id          INTEGER PRIMARY KEY,
  class_id    INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  student_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  icon        TEXT NOT NULL DEFAULT '⭐',
  points      INTEGER NOT NULL,
  source      TEXT NOT NULL DEFAULT 'behavior',
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS assignments (
  id           INTEGER PRIMARY KEY,
  class_id     INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  starter_xml  TEXT,
  reward       INTEGER NOT NULL DEFAULT 2,
  due_date     TEXT,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS submissions (
  id             INTEGER PRIMARY KEY,
  assignment_id  INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  xml            TEXT,
  thumbnail      TEXT,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','reviewed')),
  feedback       TEXT,
  stars          INTEGER,
  updated_at     INTEGER NOT NULL DEFAULT (unixepoch()),
  submitted_at   INTEGER,
  UNIQUE (assignment_id, student_id)
);
CREATE TABLE IF NOT EXISTS posts (
  id          INTEGER PRIMARY KEY,
  class_id    INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text        TEXT NOT NULL,
  submission_id INTEGER REFERENCES submissions(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_points_class ON points(class_id, student_id);
CREATE INDEX IF NOT EXISTS idx_sub_assignment ON submissions(assignment_id);
`);

// migrations for databases created by earlier versions
const cols = table => db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
if (!cols('assignments').includes('mode')) {
  db.exec("ALTER TABLE assignments ADD COLUMN mode TEXT NOT NULL DEFAULT 'game'");
}

if (!cols('assignments').includes('tests')) {
  db.exec("ALTER TABLE assignments ADD COLUMN tests TEXT"); // JSON: [{input, expected, public}]
}
if (!cols('submissions').includes('tests_passed')) {
  db.exec('ALTER TABLE submissions ADD COLUMN tests_passed INTEGER');
  db.exec('ALTER TABLE submissions ADD COLUMN tests_total INTEGER');
}

// every test run by a student, kept as history (submissions only hold the latest score).
// Code is stored once per distinct version in code_snapshots and referenced by hash.
db.exec(`
CREATE TABLE IF NOT EXISTS code_snapshots (
  hash        TEXT PRIMARY KEY,           -- sha256 of code
  code        TEXT NOT NULL,              -- readable source: Python / Logo text, or the Python-style view of Snap! blocks
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS attempts (
  id             INTEGER PRIMARY KEY,
  assignment_id  INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash      TEXT REFERENCES code_snapshots(hash),
  passed         INTEGER NOT NULL,
  total          INTEGER NOT NULL,          -- tests run in this attempt
  full_run       INTEGER NOT NULL,          -- 1 when every test of the assignment was run
  results        TEXT NOT NULL,             -- JSON: [{id, pass, output, error}]
  created_at     INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_attempts_assignment ON attempts(assignment_id, student_id, created_at);
`);

// questions students ask their teacher about a project: one thread per (assignment, student)
db.exec(`
CREATE TABLE IF NOT EXISTS messages (
  id             INTEGER PRIMARY KEY,
  assignment_id  INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,  -- whose thread
  sender_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text           TEXT NOT NULL,
  created_at     INTEGER NOT NULL DEFAULT (unixepoch()),
  read_at        INTEGER                                                   -- when the other side saw it
);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(assignment_id, student_id, id);
`);

module.exports = db;
