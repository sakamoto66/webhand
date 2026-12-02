/** Claude Code: its lean/full profile, settings, session id and transcripts. */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { AUTO_ANSWER, jsonLines, list, runEnv } from "../shared.ts";
import type { AgentAdapter, Deps, Job, Options, TaskSource, TokenCounts } from "../types.ts";

const TOKENS = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"] as const;

/** Claude Code's usage from the session's transcripts; a message is written once per content block, so count it once. */
function tokens(claudeDir: string, session: string | null): TokenCounts | null {
  if (!session) return null;
  const projects = join(claudeDir, "projects");
  const files = list(projects).flatMap((project) => {
    const base = join(projects, project, session);
    const agents = list(join(base, "subagents")).map((name) => join(base, "subagents", name));
    return [`${base}.jsonl`, ...agents].filter((file) => existsSync(file));
  });
  const usage = new Map<string, Partial<Record<(typeof TOKENS)[number], number>>>();
  for (const line of files.flatMap(jsonLines)) {
    if (line.type === "assistant" && line.message?.usage) usage.set(line.message.id, line.message.usage);
  }
  if (usage.size === 0) return null;
  const sum = (key: (typeof TOKENS)[number]) => [...usage.values()].reduce((total, one) => total + (one[key] ?? 0), 0);
  return Object.fromEntries(TOKENS.map((key) => [key, sum(key)]));
}

/** The --settings of one Claude Code run. */
function settings(job: Job, env: Record<string, string>, { full, out }: Options, task: TaskSource): string {
  // env goes into --settings too: a project's settings would otherwise override the process environment.
  // Without the user source, ~/.claude/CLAUDE.md is still found as a project file when the repository is under home.
  // AGENTS.md holds repo dev/test/lint rules that single-task batch runs do not need.
  const claudeMdExcludes = [join(homedir(), ".claude", "**"), resolve("AGENTS.md")];
  // Turned off so that no "Teach auto mode about your environment?" dialog opens once the work is done.
  const skillOverrides = { "auto-mode-setup": "off" };
  const lean = full ? {} : { disableBundledSkills: true };
  const answer = { type: "command", command: `node ${JSON.stringify(AUTO_ANSWER)}` };
  const hooks = { PreToolUse: [{ matcher: "AskUserQuestion", hooks: [answer] }] };
  // The files that hold expected answers or sign-ins, and other runs' records.
  const guard = task.guard?.(job, env, out);
  const deny = guard
    ? [
        ...guard.files.map((file) => `Read(/${file})`),
        ...guard.folders.map((folder) => `Read(/${folder}/**)`),
        ...guard.commands.map((pattern) => `Bash(*${pattern.glob}*)`),
      ]
    : [];
  const permissions = guard ? { permissions: { deny } } : {};
  return JSON.stringify({ env, claudeMdExcludes, skillOverrides, hooks, ...permissions, ...lean });
}

export const claudeAdapter: AgentAdapter = {
  name: "claude",
  defaultModel: "haiku",
  tokenKeys: TOKENS,
  profile: (full) => (full ? "full" : "lean"),
  version: (deps: Deps) => deps.claudeVersion(),
  createSession: () => randomUUID(),
  buildEnv: (job, home, options, task) => ({
    ...runEnv(job, home, options, task),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  }),
  buildCommand: (job, env, session, options, task) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    // The prompt comes first: --tools takes several values and would swallow it.
    ...[
      "claude",
      task.prompt(job, options.out, (name) => `/${name}`),
      "--model",
      options.model ?? "",
      "--session-id",
      session ?? "",
      "--strict-mcp-config",
    ],
    // The user's settings are left out, so the permission mode they might set is named here.
    ...["--setting-sources", "project", "--permission-mode", "auto"],
    ...(options.full ? [] : ["--tools", "Bash,Read,AskUserQuestion,Skill"]),
    ...["--settings", settings(job, env, options, task)],
  ],
  tokens: (deps, session) => tokens(deps.claudeDir, session),
  autoAnswers: (home) => jsonLines(join(home, "auto_answers.jsonl")).length,
};
