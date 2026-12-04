/** OpenCode: a session id the batch names, the caller's selected model, and tokens from its SQLite database. */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { runEnv } from "../shared.ts";
import type { AgentAdapter, Deps, TokenCounts } from "../types.ts";

const TOKENS = [
  "tokens_input",
  "tokens_output",
  "tokens_reasoning",
  "tokens_cache_read",
  "tokens_cache_write",
] as const;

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
 * OpenCode's usage from its SQLite database: the session's row plus those of the subagent sessions under it, which
 * their parent's row does not include. Null when none of them was written.
 */
function tokens(db: string, session: string | null): TokenCounts | null {
  if (!session) return null;
  let row: Record<string, number> | null;
  try {
    row = JSON.parse(
      execFileSync(
        "sqlite3",
        [
          "-json",
          db,
          `WITH RECURSIVE tree(id) AS (SELECT id FROM session_v2 WHERE id='${session}'
             UNION SELECT child.id FROM session_v2 child JOIN tree ON child.parent_id=tree.id)
           SELECT * FROM (SELECT count(*) AS sessions, ${TOKENS.map((key) => `sum(${key}) AS ${key}`).join(", ")}
             FROM session_v2 WHERE id IN tree) WHERE sessions>0;`,
        ],
        { encoding: "utf8" },
      ),
    )[0];
  } catch {
    return null;
  }
  if (!row) return null;
  return Object.fromEntries(TOKENS.map((key) => [key, row[key] ?? 0]));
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
  // the pane does not mark the session interrupted; Ctrl+C does. Where the key never arrives (a pane closed by hand, a
  // killed batch), the host goes on working in a running service, or is resumed when the service next starts.
  interruptKey: "ctrl+c",
  buildEnv: runEnv,
  buildCommand: (job, env, session, options, task) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    ...["opencode", "run", task.prompt(job, options.out, (name) => `/${name}`), "--auto"],
    // A model is named only when the caller names one.
    ...(options.model ? ["--model", options.model] : []),
    ...(session ? ["--session", session] : []),
  ],
  tokens: (deps, session) => tokens(deps.opencodeDb, session),
  autoAnswers: () => 0,
};
