/**
 * Runs research tasks (tasks/ or WebArena-Verified), each in a new interactive host session (claude, agy, opencode
 * or pi), in a new herdr tab with --parallel panes and a research/progress.ts pane, and appends one line per run
 * to DIR/results.jsonl.
 * Not shipped. Run from the repository root:
 * `node research/batch.ts [--tasks A,B,webarena/0] [--webarena 0,11] (give one or both) [--model MODEL] --out DIR
 * [--agent claude|agy|opencode|pi] [--repeat N] [--parallel N] [--serial A,B,webarena/0] [--full]`
 * A --tasks entry without a slash is a tasks/ name (verified by its verify()); webarena/ID is a WebArena-Verified task.
 * --webarena ID is the same as --tasks webarena/ID, so both kinds can run in one batch. Adding another verifier means
 * adding a file under research/batch/tasks/ and its line in the source table.
 * When --agent is omitted, it is detected from the caller (Antigravity -> agy, Claude Code -> claude, OpenCode -> opencode,
 * Pi -> pi, else claude). When --model is omitted, claude and agy use their default model; opencode uses the model its
 * caller's session has selected when the batch starts (from /api/session/{OPENCODE_SESSION_ID}). Opencode without a
 * caller session, and pi, pass no model unless one is named.
 * All batches of the machine together keep at most three runs under way, in the order the batches started; --parallel
 * (at most 3) is a batch's own limit within that (research/batch/registry.ts).
 * --serial names the tasks that run after all the others of the batch, each alone on the machine's queue (those that
 * change data a site shares).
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
