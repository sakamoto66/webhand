/** OpenCode: no session id of its own, the caller's selected model, and tokens from its SQLite database. */

import { execFileSync } from "node:child_process";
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

/** OpenCode's usage from the session row in its SQLite database. */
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
          `SELECT tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write FROM session WHERE id='${session}';`,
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
  createSession: () => null,
  // `opencode run` is a client: without this key, closing it leaves the session working in the server, and a session
  // cut off that way is resumed when the background service next starts. Ctrl+C marks it interrupted.
  interruptKey: "ctrl+c",
  buildEnv: runEnv,
  buildCommand: (job, env, _session, options, task) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    // A private server dies with the pane even when the key never reaches the client (a pane closed by hand), so the
    // work stops. On its own that does not mark the session interrupted: a later start of the service can resume it.
    ...["opencode", "run", task.prompt(job, options.out, (name) => `/${name}`), "--auto", "--standalone"],
    // A model is named only when the caller names one.
    ...(options.model ? ["--model", options.model] : []),
  ],
  tokens: (deps, session) => tokens(deps.opencodeDb, session),
  autoAnswers: () => 0,
};
