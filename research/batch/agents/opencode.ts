/** OpenCode: a session id the batch names, the caller's selected model, and tokens from its SQLite database. */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { runEnv } from "../shared.ts";
import type { AgentAdapter, Deps, TokenCounts } from "../types.ts";

const TOKENS = [
  "tokens_input",
  "tokens_output",
  "tokens_reasoning",
  "tokens_cache_read",
  "tokens_cache_write",
] as const;

const HANGUP = join(import.meta.dirname, "opencode-hangup.ts");

/** The caller's selected OpenCode model in `provider/model#variant` form, for the child sessions. */
export function opencodeParentModel(env: Record<string, string | undefined> = process.env): string | null {
  const session = env.OPENCODE_SESSION_ID;
  if (!session) return null;
  try {
    const reply = JSON.parse(
      execFileSync("opencode", ["api", "get", `/api/session/${encodeURIComponent(session)}`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
    const model = reply.data?.model;
    if (typeof model?.id !== "string" || typeof model.providerID !== "string") return null;
    const variant = typeof model.variant === "string" && model.variant !== "default" ? `#${model.variant}` : "";
    return `${model.providerID}/${model.id}${variant}`;
  } catch {
    return null;
  }
}

/**
 * One row about the session and the subagent sessions under it, from OpenCode's SQLite database: `select` is read
 * over their ids in `tree`. Null when none of them was written or the database cannot be read.
 */
function treeRow(db: string, session: string | null, select: string): Record<string, number> | null {
  if (!session) return null;
  try {
    const rows = JSON.parse(
      execFileSync(
        "sqlite3",
        [
          "-json",
          db,
          `WITH RECURSIVE tree(id) AS (SELECT id FROM session_v2 WHERE id='${session}'
             UNION SELECT child.id FROM session_v2 child JOIN tree ON child.parent_id=tree.id)
           SELECT * FROM (SELECT (SELECT count(*) FROM tree) AS sessions, ${select}) WHERE sessions>0;`,
        ],
        { encoding: "utf8" },
      ),
    );
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/** OpenCode's usage: the session's row plus those of its subagent sessions, which their parent's row does not include. */
function tokens(db: string, session: string | null): TokenCounts | null {
  const sums = TOKENS.map((key) => `(SELECT sum(${key}) FROM session_v2 WHERE id IN tree) AS ${key}`).join(", ");
  const row = treeRow(db, session, sums);
  if (!row) return null;
  return Object.fromEntries(TOKENS.map((key) => [key, row[key] ?? 0]));
}

/**
 * The "Continuing after restart" notices in the session and its subagents. OpenCode's background service, when it
 * starts, resumes every session marked as running that it is not running itself, with one of these notices. A session
 * that `opencode run` started on a server of its own, with no service running, is then run a second time.
 */
function restarts(db: string, session: string | null): number | null {
  const count = `(SELECT count(*) FROM session_message WHERE session_id IN tree
    AND json_extract(data, '$.metadata.notice')='restart') AS restarts`;
  return treeRow(db, session, count)?.restarts ?? null;
}

/**
 * Whether the session or a subagent of it has the running mark (`time_suspended`). It is there while the session runs
 * and stays when the host ends without an interrupt; a service that starts later resumes such a session. Read-only: no
 * `opencode` command is run, since `opencode api` would start the service.
 */
function marked(db: string, session: string): boolean | null {
  try {
    const query = `WITH RECURSIVE tree(id) AS (SELECT id FROM session_v2 WHERE id='${session}'
       UNION SELECT child.id FROM session_v2 child JOIN tree ON child.parent_id=tree.id)
     SELECT count(*) AS marked FROM session_v2 WHERE id IN tree AND time_suspended IS NOT NULL;`;
    const rows = JSON.parse(execFileSync("sqlite3", ["-readonly", "-json", db, query], { encoding: "utf8" }));
    return rows[0].marked > 0;
  } catch {
    return null;
  }
}

export const opencodeAdapter: AgentAdapter = {
  name: "opencode",
  defaultModel: null,
  tokenKeys: TOKENS,
  profile: () => "full",
  version: (deps: Deps) => deps.opencodeVersion(),
  // `opencode run --session` creates the session under a new id. Naming it here tells parallel runs apart: they share
  // the working directory and may share the prompt, and herdr reports no agent_session without its integration.
  createSession: () => `ses_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
  // `opencode run` is a client, of the background service when one is running and else of a server of its own. Closing
  // its terminal does not mark the session interrupted; Ctrl+C does, and two at once can end the client before it has
  // interrupted. opencode-hangup.ts runs it so that a closed pane interrupts it too, and passes one SIGINT on. Where
  // nothing reaches it (a batch ended by SIGKILL, whose run pane stays open), it goes on working.
  launch: "hangup-wrapper",
  interruptKey: "ctrl+c",
  buildEnv: runEnv,
  buildCommand: (job, env, session, options, task) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    ...[process.execPath, HANGUP],
    ...["opencode", "run", task.prompt(job, options.out, (name) => `/${name}`), "--auto"],
    // A model is named only when the caller names one.
    ...(options.model ? ["--model", options.model] : []),
    ...(session ? ["--session", session] : []),
  ],
  tokens: (deps, session) => tokens(deps.opencodeDb, session),
  restarts: (deps, session) => restarts(deps.opencodeDb, session),
  marked: (deps, session) => marked(deps.opencodeDb, session),
  interruptCommand: (session) => `opencode api post /api/session/${session}/interrupt`,
  autoAnswers: () => 0,
};
