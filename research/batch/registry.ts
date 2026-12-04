/**
 * The batches of this machine and their runs, in one SQLite database that every checkout and worktree shares: the
 * queue in which batches run one at a time, in the order they started, and the record of what each batch plans and has
 * done. No server runs. Each change is one immediate transaction, which a process that dies lets go of by itself, and
 * the turn of a batch whose process is gone is taken back by the next batch that looks.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The runs a batch may have under way at once: more browsers than this are not stable. */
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
  /** The runs the batch has under way at once, at most MAX_RUNNING. */
  parallel: number;
}

export interface PlannedRun {
  task: string;
  n: number;
  kind: string;
  serial: boolean;
}

export interface Registration {
  /** Whether it is this batch's turn: every batch that started before it has ended. Once true, it stays true. */
  myTurn(): boolean;
  /** Run `seq` is under way, in this home. */
  start(seq: number, home: string): void;
  finish(seq: number): void;
  /** Gives up the turn, or the place in the queue. Safe to call again. */
  end(reason: "finished" | "stopped"): void;
}

/** /proc/PID/stat from field 3 on (the command name before it may hold spaces); null where /proc is not there. */
function processStat(pid: number): string[] | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  } catch {
    return null;
  }
}

/** When the process started (field 22), to tell it from a later one with the same pid. */
const processStart = (pid: number): string | null => processStat(pid)?.[19] ?? null;

function alive(pid: number, start: string | null): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const stat = processStat(pid);
  // Z and X: the process has ended and only waits for its parent to notice.
  if (stat && (stat[0] === "Z" || stat[0] === "X")) return false;
  return start === null || !stat || stat[19] === start;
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

function open(file: string): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
  return db;
}

/** Refuses when a batch on this folder has not ended: two would make the same runs and mix their lines. */
function refuseSame(db: DatabaseSync, out: string): void {
  db.exec(SCHEMA);
  reap(db);
  const same = db.prepare("SELECT pid FROM batches WHERE ended_at IS NULL AND out = ?").get(out);
  if (same) throw new Error(`A batch with this --out is running or waiting (pid ${same.pid}): ${out}`);
}

/** As refuseSame, for a batch that has not taken its place yet, or never will because it has nothing to run. */
export function checkOut(file: string, out: string): void {
  const db = open(file);
  try {
    transaction(db, () => refuseSame(db, out));
  } finally {
    db.close();
  }
}

/** Puts a batch and its runs, in the order they are to start, at the end of the queue. */
export function register(file: string, info: BatchInfo, runs: PlannedRun[]): Registration {
  const db = open(file);
  const add = () => {
    refuseSame(db, info.out);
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
  };
  let id: number;
  try {
    id = transaction(db, add);
  } catch (error) {
    db.close();
    throw error;
  }

  let ended = false;
  const run = (sql: string, ...values: (string | number)[]) => transaction(db, () => db.prepare(sql).run(...values));
  return {
    myTurn: () =>
      transaction(db, () => {
        reap(db);
        return !db.prepare("SELECT 1 FROM batches WHERE ended_at IS NULL AND id < ?").get(id);
      }),
    start: (seq, home) =>
      void run(
        "UPDATE runs SET state = 'running', home = ?, started_at = ? WHERE batch = ? AND seq = ?",
        home,
        now(),
        id,
        seq,
      ),
    finish: (seq) =>
      void run("UPDATE runs SET state = 'done', ended_at = ? WHERE batch = ? AND seq = ?", now(), id, seq),
    end: (reason) => {
      if (ended) return;
      transaction(db, () => close(db, id, reason));
      ended = true;
      db.close();
    },
  };
}
