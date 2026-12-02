/** Pi (pi-coding-agent): one session file per id, `/skill:` commands, and usage from the assistant messages. */

import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { jsonLines, runEnv } from "../shared.ts";
import type { AgentAdapter, Deps, TaskGuard, TokenCounts } from "../types.ts";

const TOKENS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
] as const;
const USAGE_KEYS: Record<(typeof TOKENS)[number], string> = {
  input_tokens: "input",
  output_tokens: "output",
  cache_read_tokens: "cacheRead",
  cache_write_tokens: "cacheWrite",
  reasoning_tokens: "reasoning",
};
const DENY_EXTENSION = join(import.meta.dirname, "pi-deny.ts");

/** Pi's session folder: explicit, then the environment, then the setting, then the default for this working directory. */
function sessionDir(deps: Deps): string {
  if (deps.piSessionDir) return deps.piSessionDir;
  const env = process.env.PI_CODING_AGENT_SESSION_DIR;
  if (env) return resolve(env);
  try {
    const settings = JSON.parse(readFileSync(join(deps.piDir, "settings.json"), "utf8"));
    if (typeof settings.sessionDir === "string" && settings.sessionDir) {
      return isAbsolute(settings.sessionDir) ? settings.sessionDir : resolve(settings.sessionDir);
    }
  } catch {
    // No settings file, or one that cannot be read: the default below still holds.
  }
  const encoded = `--${resolve(process.cwd())
    .replace(/^[/\\]/, "")
    .replace(/[/\\:]/g, "-")}--`;
  return join(deps.piDir, "sessions", encoded);
}

/** Pi's usage from the session JSONL: one assistant message per response, each with its own usage. */
function tokens(deps: Deps, session: string | null): TokenCounts | null {
  if (!session) return null;
  const dir = sessionDir(deps);
  let file: string | undefined;
  try {
    file = readdirSync(dir).find((name) => name.endsWith(`_${session}.jsonl`));
  } catch {
    return null;
  }
  if (!file) return null;
  const usage = jsonLines(join(dir, file)).flatMap((line) =>
    line.type === "message" && line.message?.role === "assistant" && line.message.usage ? [line.message.usage] : [],
  );
  if (usage.length === 0) return null;
  const sum = (key: (typeof TOKENS)[number]) => usage.reduce((total, one) => total + (one[USAGE_KEYS[key]] ?? 0), 0);
  return Object.fromEntries(TOKENS.map((key) => [key, sum(key)]));
}

/**
 * What a guarded run must not read: the answer files and other runs' records. Bash gets no `out`, because the run
 * starts webhand with `--out-dir` and that command would otherwise be blocked; its path tools still cannot read it.
 */
function denyEnv(guard: TaskGuard): Record<string, unknown> {
  return {
    paths: [...guard.files, ...guard.folders],
    commands: [...guard.files, ...guard.commandFolders],
    patterns: guard.commands.map((pattern) => pattern.regex),
  };
}

export const piAdapter: AgentAdapter = {
  name: "pi",
  defaultModel: null,
  tokenKeys: TOKENS,
  profile: () => "full",
  version: (deps: Deps) => deps.piVersion(),
  createSession: () => randomUUID(),
  buildEnv: (job, home, options, task) => {
    const env = runEnv(job, home, options, task);
    const guard = task.guard?.(job, env, options.out);
    if (guard) env.WEBHAND_PI_DENY = JSON.stringify(denyEnv(guard));
    return env;
  },
  buildCommand: (job, env, session, options, task) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    ...[
      "pi",
      // The repository's skills and settings are the run's tools; do not stop for a trust prompt.
      "--approve",
      ...(task.guard?.(job, env, options.out) ? ["-e", DENY_EXTENSION] : []),
      ...(session ? ["--session-id", session] : []),
      // A model is named only when the caller names one.
      ...(options.model ? ["--model", options.model] : []),
      task.prompt(job, options.out, (name) => `/skill:${name}`),
    ],
  ],
  tokens,
  autoAnswers: () => 0,
};
