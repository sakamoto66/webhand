/**
 * Batch execution queue for running a reviewed runbook across rows of a CSV or JSON file, one row at a time.
 *
 * Raw row values are never copied into the batch state file: only the input file path, its SHA-256 digest,
 * parameter key names, and per-row outcomes/log paths are persisted under `~/.webhand/state/batches/`.
 * At `start --batch`, the input file's digest is re-checked and the target row's values are read fresh.
 */

import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SessionError } from "../core/errors.ts";
import { quote, stamp } from "../core/format.ts";
import { writeFileAtomic } from "../core/fs.ts";
import { checkNoCredentialKeys, readInputFile } from "./batch-input.ts";
import * as runbook from "./runbook/index.ts";
import { home } from "./session.ts";

export { parseCsv, parseJsonRows } from "./batch-input.ts";

export type BatchRowStatus =
  | "pending"
  | "running"
  | "done"
  | "blocked"
  | "budget"
  | "error"
  | "abandoned"
  | "uncertain"
  | "skipped";

export interface BatchRowState {
  row: number;
  status: BatchRowStatus;
  attempts?: number;
  reason?: string | null;
  log?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface BatchState {
  id: string;
  created_at: string;
  runbook: string;
  runbook_status: string;
  runbook_digest: string;
  allow_draft: boolean;
  input_path: string;
  input_digest: string;
  param_keys: string[];
  rows: BatchRowState[];
}

export interface ResolvedBatchRow {
  state: BatchState;
  row: number;
  total: number;
  params: Record<string, string>;
}

const BATCH_NAME = /^[A-Za-z0-9_-]{1,40}$/;

function checkBatchId(name: string): string {
  if (!BATCH_NAME.test(name)) {
    throw new SessionError(`Expected a batch name of letters, digits, - or _ (up to 40), got ${quote(name)}`);
  }
  return name;
}

function folder(): string {
  return join(home(), "batches");
}

function filePath(name: string): string {
  return join(folder(), `${checkBatchId(name)}.json`);
}

function saveBatch(state: BatchState): void {
  writeFileAtomic(filePath(state.id), JSON.stringify(state, null, 2), { mode: 0o600, dirMode: 0o700 });
}

function defaultBatchId(): string {
  const base = `batch-${stamp()
    .replace(/[^0-9]/g, "")
    .slice(0, 14)}`;
  if (!existsSync(filePath(base))) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!existsSync(filePath(candidate))) return candidate;
  }
  throw new SessionError("Could not choose a unique batch name; pass one explicitly");
}

/** Validates every row against the runbook upfront and creates a resumable batch state file. */
export function initBatch(options: { runbookName: string; inputPath: string; allowDraft?: boolean; id?: string }): {
  state: BatchState;
  startUrl: string;
} {
  const { absPath, digest, keys, rows } = readInputFile(options.inputPath);
  checkNoCredentialKeys(keys);

  const allowDraft = Boolean(options.allowDraft);
  let firstBook: runbook.Runbook | null = null;
  for (let i = 0; i < rows.length; i++) {
    try {
      const book = runbook.load(options.runbookName, rows[i]);
      if (book.status !== "approved" && !allowDraft) {
        throw new SessionError(
          `Runbook ${options.runbookName} is a draft. Trial it with --allow-draft, then get it approved`,
        );
      }
      if (!firstBook) firstBook = book;
    } catch (error) {
      if (error instanceof SessionError) throw error;
      throw new SessionError(`Row ${i + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!firstBook) throw new SessionError("Batch input has no rows");

  const id = options.id ? checkBatchId(options.id) : defaultBatchId();
  if (existsSync(filePath(id))) {
    throw new SessionError(`Batch ${quote(id)} already exists. Choose another name or clear it first`);
  }

  const state: BatchState = {
    id,
    created_at: new Date().toISOString(),
    runbook: firstBook.name,
    runbook_status: firstBook.status,
    runbook_digest: firstBook.digest,
    allow_draft: allowDraft,
    input_path: absPath,
    input_digest: digest,
    param_keys: keys,
    rows: rows.map((_, idx) => ({ row: idx + 1, status: "pending" })),
  };
  saveBatch(state);
  return { state, startUrl: firstBook.start_url };
}

export function loadBatch(id: string): BatchState {
  const path = filePath(id);
  if (!existsSync(path)) {
    const known = listBatches().map((b) => b.id);
    throw new SessionError(`Unknown batch ${quote(id)}. Saved: ${known.length ? known.join(", ") : "(none)"}`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as BatchState;
}

export function listBatches(): BatchState[] {
  if (!existsSync(folder())) return [];
  const items: BatchState[] = [];
  for (const name of readdirSync(folder()).sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      items.push(JSON.parse(readFileSync(join(folder(), name), "utf8")) as BatchState);
    } catch {
      // Ignore unreadable/partial files.
    }
  }
  items.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return items;
}

export function removeBatch(id: string): boolean {
  const path = filePath(id);
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}

/** Parses `ID` or `ID:N` (1-based row number) for `start --batch` and `batch skip`. */
export function parseBatchSpec(spec: string): { id: string; row?: number } {
  const at = spec.indexOf(":");
  if (at < 0) return { id: spec };
  const id = spec.slice(0, at);
  const tail = spec.slice(at + 1);
  if (!id || !/^[1-9]\d*$/.test(tail)) {
    throw new SessionError(`Expected batch ID or ID:ROW (1-based integer), got ${quote(spec)}`);
  }
  return { id, row: Number(tail) };
}

/** Resolves the next pending row (or an explicit ID:N row), verifying the input file has not changed. */
export function resolveBatchRow(id: string, requestedRow?: number): ResolvedBatchRow {
  const state = loadBatch(id);
  const { digest, rows } = readInputFile(state.input_path);
  if (digest !== state.input_digest) {
    throw new SessionError(
      `Batch ${quote(id)} input file changed since init (${state.input_path}). Create a new batch to avoid row mismatch.`,
    );
  }
  let entry: BatchRowState | undefined;
  if (requestedRow != null) {
    if (!Number.isInteger(requestedRow) || requestedRow < 1 || requestedRow > state.rows.length) {
      throw new SessionError(`Row ${requestedRow} is out of range (1..${state.rows.length})`);
    }
    entry = state.rows[requestedRow - 1];
    if (entry.status === "done") {
      throw new SessionError(`Batch ${quote(id)} row ${entry.row} is already done; refusing to run it again`);
    }
    if (entry.status === "uncertain") {
      throw new SessionError(
        `Batch ${quote(id)} row ${entry.row} ended UNCERTAIN (a change may have occurred); refusing to retry`,
      );
    }
    if (entry.status === "running") {
      throw new SessionError(`Batch ${quote(id)} row ${entry.row} is currently marked running`);
    }
  } else {
    entry = state.rows.find((row) => row.status === "pending");
    if (!entry) {
      throw new SessionError(`Batch ${quote(id)} has no pending rows left. Run: webhand batch status ${id}`);
    }
  }
  const params = rows[entry.row - 1];
  if (!params) throw new SessionError(`Row ${entry.row} missing from batch input file`);
  return { state, row: entry.row, total: state.rows.length, params };
}

export function markRowRunning(id: string, row: number): void {
  const state = loadBatch(id);
  const entry = state.rows[row - 1];
  if (!entry) return;
  entry.status = "running";
  entry.started_at = new Date().toISOString();
  saveBatch(state);
}

export function recordRowOutcome(
  id: string,
  row: number,
  outcome: { status: BatchRowStatus; reason?: string | null; attempts?: number; log?: string | null },
): { nextPending: number | null; total: number } {
  const state = loadBatch(id);
  const entry = state.rows[row - 1];
  if (entry) {
    entry.status = outcome.status;
    entry.attempts = outcome.attempts;
    entry.reason = outcome.reason ?? null;
    entry.log = outcome.log ?? null;
    entry.finished_at = new Date().toISOString();
    saveBatch(state);
  }
  const next = state.rows.find((item) => item.status === "pending")?.row ?? null;
  return { nextPending: next, total: state.rows.length };
}

export function skipRow(id: string, row: number, reason?: string): BatchRowState {
  const state = loadBatch(id);
  if (!Number.isInteger(row) || row < 1 || row > state.rows.length) {
    throw new SessionError(`Row ${row} is out of range (1..${state.rows.length})`);
  }
  const entry = state.rows[row - 1];
  if (entry.status === "done" || entry.status === "uncertain") {
    throw new SessionError(`Batch ${quote(id)} row ${row} is ${entry.status} and cannot be skipped`);
  }
  entry.status = "skipped";
  entry.reason = reason ?? "skipped by user";
  entry.finished_at = new Date().toISOString();
  saveBatch(state);
  return entry;
}

export function batchCounts(state: BatchState): Record<BatchRowStatus, number> {
  const counts: Record<BatchRowStatus, number> = {
    pending: 0,
    running: 0,
    done: 0,
    blocked: 0,
    budget: 0,
    error: 0,
    abandoned: 0,
    uncertain: 0,
    skipped: 0,
  };
  for (const row of state.rows) counts[row.status] += 1;
  return counts;
}
