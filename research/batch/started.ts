/**
 * The sessions a batch started, kept in DIR/started.jsonl for a host that resumes sessions: a batch ended by SIGKILL,
 * or any end before a run's line, leaves no other record of the id.
 */

import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { jsonLines } from "./shared.ts";
import type { AgentAdapter, Deps, Json } from "./types.ts";

const file = (out: string) => join(out, "started.jsonl");

export function recordStarted(out: string, entry: { session_id: string; task: string; home: string }): void {
  appendFileSync(file(out), `${JSON.stringify(entry)}\n`);
}

/**
 * Warnings for the sessions started in this DIR that have no result line and are still marked as running. Nothing is
 * stopped here: the command that would stop one starts OpenCode's service when it is not running.
 */
export function orphanLines(out: string, rows: Json[], adapter: AgentAdapter, deps: Deps): string[] {
  const { marked, interruptCommand } = adapter;
  if (!marked || !interruptCommand) return [];
  const recorded = new Set(rows.map((row) => row.session_id));
  const left = jsonLines(file(out)).filter(
    // The id goes into a database query and a command to copy: only the form the batch writes.
    (one) => typeof one.session_id === "string" && /^ses_[A-Za-z0-9]+$/.test(one.session_id),
  );
  let unread = 0;
  const lines = left
    .filter((one) => !recorded.has(one.session_id))
    .flatMap((one) => {
      const state = marked(deps, one.session_id);
      if (state === null) unread += 1;
      if (!state) return [];
      return [
        `WARNING: ${one.task} session ${one.session_id} has no result line and is still marked as running.`,
        "  It may be running now, for example in another batch. If it is not, the host resumes it when its service next starts.",
        `  Only while the service is running (check with \`opencode service status\`), stop it with: ${interruptCommand(one.session_id)}`,
        "  While the service is stopped, do not run that command: it starts the service, which resumes this and other sessions. It will be resumed at the next start; there is no safe way to stop it before that.",
      ];
    });
  if (unread > 0)
    lines.push(`WARNING: could not check ${unread} started session(s) without a result line in ${file(out)}`);
  return lines;
}
