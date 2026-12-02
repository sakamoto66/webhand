/** Antigravity CLI: always the full profile, its own settings, and tokens from transcript.jsonl files. */

import { join } from "node:path";
import { jsonLines, runEnv } from "../shared.ts";
import type { AgentAdapter, Deps, Job, Options, TaskSource, TokenCounts } from "../types.ts";

const TOKENS = ["input_tokens", "output_tokens", "cache_read_tokens"] as const;

/** Antigravity CLI's usage from the session's transcript and any invoked subagent transcripts. */
function tokens(agyDir: string, session: string | null): TokenCounts | null {
  if (!session) return null;
  const visited = new Set<string>();
  const entries: Partial<Record<(typeof TOKENS)[number], number>>[] = [];

  const collect = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const file = join(agyDir, "brain", id, ".system_generated", "logs", "transcript.jsonl");
    const lines = jsonLines(file);
    const perFile = new Map<string, Partial<Record<(typeof TOKENS)[number], number>>>();
    lines.forEach((line, index) => {
      if (
        line.type === "PLANNER_RESPONSE" &&
        (typeof line.input_tokens === "number" ||
          typeof line.output_tokens === "number" ||
          typeof line.cache_read_tokens === "number")
      ) {
        const key =
          line.step_index !== undefined && line.step_index !== null ? `step:${line.step_index}` : `line:${index}`;
        perFile.set(key, {
          input_tokens: typeof line.input_tokens === "number" ? line.input_tokens : 0,
          output_tokens: typeof line.output_tokens === "number" ? line.output_tokens : 0,
          cache_read_tokens: typeof line.cache_read_tokens === "number" ? line.cache_read_tokens : 0,
        });
      } else if (line.type === "GENERIC" && typeof line.content === "string") {
        for (const match of line.content.matchAll(/"conversationId"\s*:\s*"([^"]+)"/g)) {
          collect(match[1]);
        }
      }
    });
    entries.push(...perFile.values());
  };

  collect(session);
  if (entries.length === 0) return null;
  const sum = (key: (typeof TOKENS)[number]) => entries.reduce((total, one) => total + (one[key] ?? 0), 0);
  return Object.fromEntries(TOKENS.map((key) => [key, sum(key)]));
}

/** The --settings of one Antigravity CLI run. */
function settings(job: Job, env: Record<string, string>, { out }: Options, task: TaskSource): string {
  const allow = ["command(node research/webhand.ts)", "command(node research/webarena.ts)"];
  const guard = task.guard?.(job, env, out);
  const deny = guard
    ? [
        ...guard.files.map((file) => `read_file(${file})`),
        ...guard.folders.map((folder) => `read_file(${folder})`),
        ...guard.commands.map((pattern) => `command(regex:.*${pattern.regex}.*)`),
      ]
    : [];
  const permissions = guard ? { allow, deny } : { allow };
  return JSON.stringify({
    agentMode: "auto",
    // Linux terminal sandbox isolates 127.0.0.1 loopback and blocks Chrome CDP (e.g. verify() inside finish);
    // permissions.deny still takes precedence under Deny > Ask > Allow even with always-proceed.
    toolPermission: "always-proceed",
    artifactReviewPolicy: "always-proceed",
    trustedWorkspaces: [process.cwd()],
    permissions,
  });
}

export const agyAdapter: AgentAdapter = {
  name: "agy",
  defaultModel: "gemini-4-hydrogen-low",
  tokenKeys: TOKENS,
  profile: () => "full",
  version: (deps: Deps) => deps.agyVersion(),
  createSession: () => null,
  buildEnv: runEnv,
  buildCommand: (job, env, _session, options, task) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    ...[
      "agy",
      "-i",
      task.prompt(job, options.out, (name) => `/${name}`),
      "--model",
      options.model ?? "",
      "--mode",
      "auto",
    ],
    ...["--settings", settings(job, env, options, task)],
  ],
  tokens: (deps, session) => tokens(deps.agyDir, session),
  autoAnswers: () => 0,
};
