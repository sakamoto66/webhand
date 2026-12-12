/**
 * Codex: started through its acpx adapter in its `agent-full-access` mode, with the guard given as a PreToolUse hook
 * in CODEX_CONFIG, which codex runs only once its hash is trusted.
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import { denyRules } from "../guards/rules.ts";
import type { AgentAdapter, RunFile, TaskGuard } from "../types.ts";
import { guardScript, plainIsolation, quote, RULES, slash } from "./shared.ts";

/** Codex's adapter, named exactly: acpx 0.24.0's own is `^1.1.5`, which npx resolves at run time (1.13.1 on 2026-12-12). */
export const CODEX_ADAPTER = "@agentclientprotocol/codex-acp@1.13.1";

const MATCHER = ".*";
const HOOK_KEY = "/<session-flags>/config.toml:pre_tool_use:0:0";
const HASH_TIMEOUT_MS = 20_000;

/** The command of codex's PreToolUse hook for a run whose guard files are in `dir`. */
const hookCommand = (dir: string) =>
  `${quote(process.execPath)} ${quote(guardScript("codex.ts"))} ${quote(join(dir, RULES))}`;

/** The rules a codex run's hook reads. */
const guardFiles = (guard: TaskGuard): RunFile[] => [{ path: RULES, text: JSON.stringify(denyRules(guard)) }];

/**
 * Codex's environment for every run. codex-acp starts each turn with a sandbox policy of its own whose network is off
 * (and CODEX_CONFIG cannot change that), and webhand needs the network, so the run is in codex's `agent-full-access`
 * mode. A guarded run's expected answers are then denied by a PreToolUse hook given in CODEX_CONFIG: an unguarded run
 * has no hook. Codex runs a hook only when its hash is trusted (`hooks.state`); `hash` is what codex itself reports
 * for this hook (`hooks/list`).
 */
function codexEnv(dir: string, guarded: boolean, hash: string | null): Record<string, string> {
  const env: Record<string, string> = { INITIAL_AGENT_MODE: "agent-full-access" };
  if (!guarded) return env;
  if (!hash) throw new Error("codex did not report the guard hook's hash");
  const config = {
    hooks: {
      PreToolUse: [{ matcher: MATCHER, hooks: [{ type: "command", command: hookCommand(dir) }] }],
      state: { [HOOK_KEY]: { trusted_hash: hash } },
    },
  };
  return { ...env, CODEX_CONFIG: JSON.stringify(config) };
}

/** The `-c` override with which `codex app-server` is asked for the hash of the guard hook. */
const hookOverride = (dir: string) =>
  `hooks.PreToolUse=[{matcher=${JSON.stringify(MATCHER)},hooks=[{type="command",command=${JSON.stringify(hookCommand(dir))}}]}]`;

/** The hash `hooks/list` reports for the guard hook of a run whose guard files are in `dir`; null if it reports none. */
export function codexHookHash(dir: string): Promise<string | null> {
  return new Promise((done) => {
    const child = spawn("codex", ["app-server", "-c", hookOverride(dir)], {
      cwd: dir,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let buffer = "";
    let finished = false;
    const finish = (hash: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      done(hash);
    };
    const timer = setTimeout(() => finish(null), HASH_TIMEOUT_MS);
    child.on("error", () => finish(null));
    child.on("close", () => finish(null));
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const message = JSON.parse(line);
          if (message.id === 2) finish(message.result?.data?.[0]?.hooks?.[0]?.currentHash ?? null);
        } catch {
          // Not a message.
        }
      }
    });
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "webhand-batch", version: "0" } } });
    setTimeout(() => send({ method: "initialized" }), 300);
    setTimeout(() => send({ id: 2, method: "hooks/list", params: { cwds: [dir] } }), 600);
  });
}

export const codex: AgentAdapter = {
  name: "codex",
  defaultModel: null,
  confirmed: true,
  profile: () => "full",
  launch: () => ({
    args: ["--agent", `npx -y ${CODEX_ADAPTER}`],
    adapter: CODEX_ADAPTER,
    pinned: true,
    host: null,
  }),
  skill: slash,
  guardFiles,
  hostEnv: async (dir, guarded, deps) => codexEnv(dir, guarded, guarded ? await deps.codexHookHash(dir) : null),
  isolation: plainIsolation(
    "codex",
    "a PreToolUse hook in CODEX_CONFIG (trusted by its hash) blocks the tool calls that name the answer files or other runs' records",
    {
      sandbox: "codex runs in its agent-full-access mode: codex-acp's own sandbox has no network, which webhand needs",
    },
  ),
};
