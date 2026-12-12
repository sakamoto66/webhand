/** Antigravity: its own ACP server (`agy acp`), with the guard given as a PreToolUse hook in the working directory. */

import { join } from "node:path";
import { denyRules } from "../guards/rules.ts";
import type { AgentAdapter, RunFile, TaskGuard } from "../types.ts";
import { guardScript, plainIsolation, quote, RULES, slash } from "./shared.ts";

/**
 * Antigravity reads `<working directory>/.agents/hooks.json`; its PreToolUse hook runs from that folder and may deny a
 * call. `agy acp` takes no `--settings`, so its `permissions.deny` cannot be given here.
 */
function guardFiles(guard: TaskGuard): RunFile[] {
  const command = `${quote(process.execPath)} ${quote(guardScript("agy.ts"))} ${quote(join("..", RULES))}`;
  return [
    { path: RULES, text: JSON.stringify(denyRules(guard)) },
    {
      path: ".agents/hooks.json",
      text: JSON.stringify({
        "webhand-guard": { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command }] }] },
      }),
    },
  ];
}

// The host's own ACP server, by command: acpx's name for it does not start on the research machine.
export const agy: AgentAdapter = {
  name: "agy",
  defaultModel: "gemini-4-hydrogen-low",
  confirmed: false,
  profile: () => "full",
  launch: (deps) => ({
    args: ["--agent", "agy acp"],
    adapter: "agy acp",
    pinned: false,
    host: deps.hostVersion("agy"),
  }),
  skill: slash,
  guardFiles,
  keepEnv: ["ANTIGRAVITY_APP_DATA_DIR"],
  detect: {
    env: (env) => Boolean(env.ANTIGRAVITY_SOURCE_METADATA),
    process: /^(?:agy(?:\..*)?|antigravity(?:-.*)?)$/,
    lateEnv: (env) => Boolean(env.ANTIGRAVITY_AGENTAPI_EXE),
  },
  isolation: plainIsolation(
    "agy",
    "a PreToolUse hook in the run's .agents/hooks.json denies the answer files and other runs' records",
  ),
};
