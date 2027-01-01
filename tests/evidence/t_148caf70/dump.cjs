// t_148caf70: canonical digest of /data/pm.db, run INSIDE the backup image
// (uid 10001, better-sqlite3 of the image), fed on stdin: `node - <label>`.
// Prints per table: row count and the SHA-256 of a canonical JSON of every row
// (all columns, rows sorted by every column, BLOBs as hex). Prints no value.
const { createHash } = require('node:crypto');
const Database = require('better-sqlite3');
const label = process.argv[2] || 'dump';
const db = new Database('/data/pm.db', { fileMustExist: true, readonly: true });
const tables = db
  .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all();
const norm = (v) => (Buffer.isBuffer(v) ? { hex: v.toString('hex') } : typeof v === 'bigint' ? String(v) : v);
const all = createHash('sha256');
const allButSessions = createHash('sha256');
for (const t of tables) {
  const cols = db.prepare(`PRAGMA table_info("${t.name}")`).all().map((c) => c.name);
  const order = cols.map((_, i) => String(i + 1)).join(', ');
  const rows = db.prepare(`SELECT * FROM "${t.name}" ORDER BY ${order}`).raw(true).all();
  const canon = JSON.stringify({ cols, rows: rows.map((r) => r.map(norm)) });
  const h = createHash('sha256').update(canon).digest('hex');
  all.update(`${t.name}:${h}\n`);
  if (t.name !== 'sessions' && t.name !== 'refresh_tokens') allButSessions.update(`${t.name}:${h}\n`);
  console.log(`${label}  table ${t.name.padEnd(22)} rows ${String(rows.length).padStart(4)}  sha256 ${h}`);
}
const schema = createHash('sha256')
  .update(db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => `${r.type}|${r.name}|${r.sql}`).join('\n'))
  .digest('hex');
console.log(`${label}  schema (tables+indexes) sha256 ${schema}`);
console.log(`${label}  ALL tables                 sha256 ${all.digest('hex')}`);
console.log(`${label}  ALL but sessions/refresh   sha256 ${allButSessions.digest('hex')}`);
db.close();
