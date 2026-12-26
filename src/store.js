import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UserError } from './util.js';

/**
 * Durable state. Missions and universes are JSON documents; `events` is an append-only log that
 * the interface folds to render any past moment, so replay needs no separate recording.
 */
export class Store {
  constructor(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dataDir, 0o700);
    this.dataDir = dataDir;
    this.lockPath = path.join(dataDir, 'lock');
    this.#lock();
    this.db = new DatabaseSync(path.join(dataDir, 'parallel.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS missions (id TEXT PRIMARY KEY, created INTEGER, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS universes (id TEXT PRIMARY KEY, mission TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, mission TEXT, universe TEXT, ts INTEGER, type TEXT, data TEXT);
      CREATE INDEX IF NOT EXISTS events_mission ON events (mission, seq);
      CREATE TABLE IF NOT EXISTS runs (marker TEXT PRIMARY KEY, pid INTEGER, started TEXT, label TEXT);
      CREATE TABLE IF NOT EXISTS outcomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, mission TEXT, goal TEXT, kind TEXT, stance TEXT,
        reward REAL, note TEXT);
      PRAGMA user_version = 1;
    `);
    this.q = {
      putMission: this.db.prepare('INSERT INTO missions VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data'),
      putUniverse: this.db.prepare('INSERT INTO universes VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data'),
      addEvent: this.db.prepare('INSERT INTO events (mission,universe,ts,type,data) VALUES (?,?,?,?,?)'),
      events: this.db.prepare('SELECT * FROM events WHERE mission=? AND seq>? ORDER BY seq LIMIT ?'),
      addRun: this.db.prepare('INSERT OR REPLACE INTO runs VALUES (?,?,?,?)'),
      delRun: this.db.prepare('DELETE FROM runs WHERE marker=?'),
      addOutcome: this.db.prepare('INSERT INTO outcomes (ts,mission,goal,kind,stance,reward,note) VALUES (?,?,?,?,?,?,?)'),
    };
  }

  /** One server per data directory; a stale lock from a dead process is taken over. */
  #lock() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.writeFileSync(this.lockPath, String(process.pid), { flag: 'wx' });
        return;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        const pid = Number(fs.readFileSync(this.lockPath, 'utf8'));
        let alive = false;
        try { process.kill(pid, 0); alive = pid !== process.pid; } catch (err) { alive = err.code === 'EPERM'; }
        if (alive) {
          throw new UserError(`PARALLEL is already running with this data directory (pid ${pid}).`, {
            hint: `Use the running window, stop that process, or pass --data <dir> to use another directory.`,
          });
        }
        fs.rmSync(this.lockPath, { force: true });
      }
    }
    throw new UserError('Could not lock the data directory.');
  }

  loadAll() {
    const parse = (r) => JSON.parse(r.data);
    return {
      missions: this.db.prepare('SELECT data FROM missions ORDER BY created').all().map(parse),
      universes: this.db.prepare('SELECT data FROM universes').all().map(parse),
    };
  }
  saveMission(m) { this.q.putMission.run(m.id, m.created, JSON.stringify(m)); }
  saveUniverse(u) { this.q.putUniverse.run(u.id, u.mission, JSON.stringify(u)); }
  deleteMission(id) {
    for (const t of ['universes', 'events']) this.db.prepare(`DELETE FROM ${t} WHERE mission=?`).run(id);
    this.db.prepare('DELETE FROM missions WHERE id=?').run(id);
  }
  addEvent(mission, universe, type, data) {
    const ts = Date.now();
    const { lastInsertRowid } = this.q.addEvent.run(mission, universe ?? null, ts, type, JSON.stringify(data ?? {}));
    return { seq: Number(lastInsertRowid), mission, universe: universe ?? null, ts, type, data: data ?? {} };
  }
  events(mission, after = 0, limit = 100000) {
    return this.q.events.all(mission, after, limit).map((r) => ({ ...r, data: JSON.parse(r.data) }));
  }
  runs() { return this.db.prepare('SELECT * FROM runs').all(); }
  outcomes() { return this.db.prepare('SELECT * FROM outcomes ORDER BY ts').all(); }
  close() {
    if (!this.db) return;
    this.db.close();
    this.db = null;
    fs.rmSync(this.lockPath, { force: true });
  }
}
