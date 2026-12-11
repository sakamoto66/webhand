/**
 * Runs research tasks (tasks/ or WebArena-Verified), each in a new interactive host session (claude, agy, opencode
 * or pi), in a new herdr tab with --parallel panes, and appends one line per run to DIR/results.jsonl. Opens the
 * dashboard (research/progress.ts) in its own tab when none runs; research/batches.ts reads the results later.
 * Not shipped. Run from the repository root:
 * `node research/batch.ts [--tasks A,B,webarena/0] [--webarena 0,11] (give one or both) [--model MODEL] --out DIR
 * [--agent claude|agy|opencode|pi] [--repeat N] [--parallel N] [--serial A,B,webarena/0] [--full] [--eval-every N]
 * [--max-ng N]`
 * A --tasks entry without a slash is a tasks/ name (verified by its verify()); webarena/ID is a WebArena-Verified task.
 * --webarena ID is the same as --tasks webarena/ID, so both kinds can run in one batch. Adding another verifier means
 * adding a file under research/batch/tasks/ and its line in the source table.
 * When --agent is omitted, it is detected from the caller (Antigravity -> agy, Claude Code -> claude, OpenCode -> opencode,
 * Pi -> pi, else claude). When --model is omitted, claude and agy use their default model; opencode uses the model its
 * caller's session has selected when the batch starts (from /api/session/{OPENCODE_SESSION_ID}). Opencode without a
 * caller session, and pi, pass no model unless one is named.
 * --serial names the tasks that run one at a time after all the others (those that change data a site shares).
 * The batches of the machine run one at a time, in the order they started (research/batch/registry.ts); a batch has at
 * most three runs under way, whatever --parallel says.
 * --eval-every N (default 10, 0 = only at the end) scores the runs made so far every N runs (WebArena's eval; tasks/
 * runs are scored as they end) and prints an EVAL line. --max-ng N (off unless given) starts no more runs once N runs of
 * this batch are NG; the runs under way finish, then the usual report.
 * It stops on uncommitted files, and when DIR/results.jsonl or the next run is not on the commit it started on.
 *
 * The pieces live in research/batch/ (types, specs, shared, detect, agents/<name>, runner, deps, cli), one file per agent
 * like src/engines/. This file stays the entry point.
 */

import { pathToFileURL } from "node:url";
import { batch } from "./batch/index.ts";

export * from "./batch/index.ts";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await batch(process.argv.slice(2));
}
