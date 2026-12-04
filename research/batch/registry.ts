/**
 * The batches of this machine and their runs, in one SQLite database that every checkout and worktree shares: the
 * queue that keeps all batches together at MAX_RUNNING runs, and the record of what each batch plans and has done.
 * No server runs. Each change is one immediate transaction, which a process that dies lets go of by itself, and the
 * runs of a batch whose process is gone are taken back by the next batch that looks.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The runs that may be under way at once, over all batches: more browsers than this are not stable. */
export const MAX_RUNNING = 3;
const BUSY_MS = 60_000;

/** Not under WEBHAND_HOME, which a batch replaces for each run. The variable is for tests. */
export const registryFile = (): string =>
  process.env.WEBHAND_RESEARCH_BATCHES || join(homedir(), ".webhand", "research", "batches.db");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, pid_start TEXT, started_at TEXT NOT NULL, ended_at TEXT,
  end_reason TEXT, out TEXT NOT NULL, cwd TEXT NOT NULL, agent TEXT NOT NULL, model TEXT, commit_hash TEXT NOT NULL,
  parallel INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  batch INTEGER NOT NULL, seq INTEGER NOT NULL, task TEXT NOT NULL, n INTEGER NOT NULL, kind TEXT NOT NULL,
  serial INTEGER NOT NULL, state TEXT NOT NULL, home TEXT, started_at TEXT, ended_at TEXT, PRIMARY KEY (batch, seq));
`;

export interface BatchInfo {
  out: string;
  cwd: string;
  agent: string;
  model: string | null;
  commit: string;
  /** The batch's own limit; MAX_RUNNING still holds over all batches. */
  parallel: number;
}

export interface PlannedRun {
  task: string;
  n: number;
  kind: string;
  serial: boolean;
}

export interface Ticket {
  started: boolean;
  /** The runs under way over all batches, before this one. */
  running: number;
}

export interface Registration {
  /**
   * Takes a slot for the run when it is this batch's turn. `onStart` is called while no other batch can start a run,
   * with the number of runs of the same kind that are under way.
   */
  tryStart(seq: number, onStart: (sameKind: number) => void): Ticket;
  home(seq: number, home: string): void;
  finish(seq: number): void;
  /** Drops the runs not started; those under way keep their slots. */
  giveUp(): void;
  /** Gives up the runs not started. Safe to call again. */
  end(reason: "finished" | "stopped"): void;
}

/** When the process started, to tell it from a later one with the same pid; null where /proc is not there. */
function processStart(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Field 22; the command name before it may hold spaces, so count from its closing bracket.
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
  } catch {
    return null;
  }
}

function alive(pid: number, start: string | null): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const now = processStart(pid);
  return start === null || now === null || now === start;
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const now = () => new Date().toISOString();

/** Ends a batch: what was running was interrupted, what was waiting will not run. */
function close(db: DatabaseSync, id: number, reason: string): void {
  db.prepare("UPDATE runs SET state = 'interrupted', ended_at = ? WHERE batch = ? AND state = 'running'").run(
    now(),
    id,
  );
  db.prepare("UPDATE runs SET state = 'dropped' WHERE batch = ? AND state = 'waiting'").run(id);
  db.prepare("UPDATE batches SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL").run(
    now(),
    reason,
    id,
  );
}

/** The batches whose process is gone give their slots and places back. */
function reap(db: DatabaseSync): void {
  const open = db.prepare("SELECT id, pid, pid_start FROM batches WHERE ended_at IS NULL").all();
  for (const row of open) {
    if (!alive(row.pid as number, row.pid_start as string | null)) close(db, row.id as number, "dead");
  }
}

interface Open {
  id: number;
  parallel: number;
  running: number;
  waiting: number;
  /** The waiting runs before the first serial one. */
  together: number;
}

const OPEN = `
SELECT b.id AS id, b.parallel AS parallel,
  COUNT(CASE WHEN r.state = 'running' THEN 1 END) AS running,
  COUNT(CASE WHEN r.state = 'waiting' THEN 1 END) AS waiting,
  COUNT(CASE WHEN r.state = 'waiting' AND r.seq < COALESCE(
    (SELECT MIN(s.seq) FROM runs s WHERE s.batch = b.id AND s.state = 'waiting' AND s.serial = 1), 1e18)
    THEN 1 END) AS together
FROM batches b JOIN runs r ON r.batch = b.id WHERE b.ended_at IS NULL GROUP BY b.id ORDER BY b.id`;

/**
 * Whether batch `id` may start its next run. Batches are served in the order they were registered: a slot is left for
 * every run an earlier batch could start now. A serial run runs alone, and no later batch passes one that is next.
 */
function turn(db: DatabaseSync, id: number, serial: boolean): { free: boolean; running: number } {
  const open = db.prepare(OPEN).all() as unknown as Open[];
  const running = open.reduce((sum, one) => sum + one.running, 0);
  const alone = db.prepare("SELECT 1 FROM runs WHERE state = 'running' AND serial = 1").get();
  const mine = open.find((one) => one.id === id);
  if (alone || !mine || mine.running >= mine.parallel) return { free: false, running };
  let kept = 0;
  for (const one of open) {
    if (one.id >= id) break;
    if (one.waiting > 0 && one.together === 0) return { free: false, running };
    kept += Math.max(0, Math.min(one.together, one.parallel - one.running));
  }
  const free = serial ? running === 0 && kept === 0 : running + kept < MAX_RUNNING;
  return { free, running };
}

/** Puts a batch and its runs, in the order they are to start, at the end of the queue. */
export function register(file: string, info: BatchInfo, runs: PlannedRun[]): Registration {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
  const id = transaction(db, () => {
    db.exec(SCHEMA);
    reap(db);
    // Two batches on one folder would make the same runs and mix their lines in results.jsonl.
    const same = db.prepare("SELECT pid FROM batches WHERE ended_at IS NULL AND out = ?").get(info.out);
    if (same) throw new Error(`A batch with this --out is running or waiting (pid ${same.pid}): ${info.out}`);
    const added = db
      .prepare(
        `INSERT INTO batches (pid, pid_start, started_at, out, cwd, agent, model, commit_hash, parallel)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        process.pid,
        processStart(process.pid),
        now(),
        info.out,
        info.cwd,
        info.agent,
        info.model,
        info.commit,
        info.parallel,
      );
    const batch = Number(added.lastInsertRowid);
    const insert = db.prepare(
      "INSERT INTO runs (batch, seq, task, n, kind, serial, state) VALUES (?, ?, ?, ?, ?, ?, 'waiting')",
    );
    for (const [seq, run] of runs.entries()) insert.run(batch, seq, run.task, run.n, run.kind, run.serial ? 1 : 0);
    return batch;
  });

  let ended = false;
  const run = (sql: string, ...values: (string | number)[]) => transaction(db, () => db.prepare(sql).run(...values));
  return {
    tryStart: (seq, onStart) =>
      transaction(db, () => {
        reap(db);
        const next = db
          .prepare("SELECT kind, serial FROM runs WHERE batch = ? AND seq = ? AND state = 'waiting'")
          .get(id, seq);
        const { free, running } = turn(db, id, next?.serial === 1);
        if (!free || !next) return { started: false, running };
        const sameKind = db
          .prepare("SELECT COUNT(*) AS n FROM runs WHERE state = 'running' AND kind = ?")
          .get(next.kind as string);
        db.prepare("UPDATE runs SET state = 'running', started_at = ? WHERE batch = ? AND seq = ?").run(now(), id, seq);
        onStart(Number(sameKind?.n ?? 0));
        return { started: true, running };
      }),
    home: (seq, home) => void run("UPDATE runs SET home = ? WHERE batch = ? AND seq = ?", home, id, seq),
    finish: (seq) =>
      void run("UPDATE runs SET state = 'done', ended_at = ? WHERE batch = ? AND seq = ?", now(), id, seq),
    giveUp: () => void run("UPDATE runs SET state = 'dropped' WHERE batch = ? AND state = 'waiting'", id),
    end: (reason) => {
      if (ended) return;
      transaction(db, () => close(db, id, reason));
      ended = true;
      db.close();
    },
  };
}
