/**
 * The guard of the hosts that take no `--settings` through acpx: what each is given in the run's working directory,
 * and the environment it needs, so that it denies the task's expected answers (see TaskGuard). Claude's is its
 * `.claude/settings.json` (claudeSettings in acpx.ts). The rules the agy and pi guards share are in guards/rules.ts.
 */

import { join } from "node:path";
import { denyRules } from "./guards/rules.ts";
import type { RunFile, TaskGuard } from "./types.ts";

const RULES = ".webhand-guard/rules.json";
const PI_COMMAND = ".webhand-guard/pi";

/** A path in a shell command or a command line as one word. */
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Antigravity reads `<working directory>/.agents/hooks.json`; its PreToolUse hook runs from that folder and may deny a
 * call. `agy acp` takes no `--settings`, so its `permissions.deny` cannot be given here.
 */
export function agyGuardFiles(guard: TaskGuard): RunFile[] {
  const hook = join(import.meta.dirname, "guards", "agy.ts");
  const command = `${quote(process.execPath)} ${quote(hook)} ${quote(join("..", RULES))}`;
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

/**
 * OpenCode reads `<working directory>/opencode.json`. A path inside the working directory is matched relative to it
 * and one outside it as an absolute path, and the guard's paths are outside it. `read` and `bash` rules stop the read
 * tool and shell commands; the grep and glob tools only ask `external_directory` about the folder they search, so the
 * guard's folders are denied there too. Only denials are written, so everything else is as it was. A search of a
 * folder above the guard's, or of the answer file itself, is not stopped (tried on opencode 2.4.5).
 */
export function opencodeGuardFiles(guard: TaskGuard): RunFile[] {
  const rules = denyRules(guard);
  const deny = (patterns: string[]) => Object.fromEntries(patterns.map((pattern) => [pattern, "deny"]));
  const folders = guard.folders.flatMap((folder) => [folder, `${folder}/*`]);
  const config = {
    $schema: "https://opencode.ai/config.json",
    permission: {
      read: deny([...guard.files, ...folders, ...guard.commands.map((pattern) => `*${pattern.glob}`)]),
      bash: deny([...rules.commands, ...guard.commands.map((pattern) => pattern.glob)].map((one) => `*${one}*`)),
      external_directory: deny(folders),
    },
  };
  return [{ path: "opencode.json", text: JSON.stringify(config) }];
}

/**
 * Pi loads an extension named with `-e`, and pi-acp starts the pi that PI_ACP_PI_COMMAND names with its own arguments.
 * That command is a script of the run that adds `-e` and the rules' path.
 */
export function piGuardFiles(guard: TaskGuard): RunFile[] {
  const extension = join(import.meta.dirname, "guards", "pi.ts");
  const script = [
    "#!/bin/sh",
    'here=$(dirname "$0")',
    `WEBHAND_GUARD="$here/rules.json" exec pi -e ${quote(extension)} "$@"`,
    "",
  ].join("\n");
  return [
    { path: RULES, text: JSON.stringify(denyRules(guard)) },
    { path: PI_COMMAND, text: script, executable: true },
  ];
}

const CODEX_MATCHER = ".*";
const HOOK_KEY = "/<session-flags>/config.toml:pre_tool_use:0:0";

/** The command of codex's PreToolUse hook for a run whose guard files are in `dir`. */
const codexHookCommand = (dir: string) =>
  `${quote(process.execPath)} ${quote(join(import.meta.dirname, "guards", "codex.ts"))} ${quote(join(dir, RULES))}`;

/** The rules a codex run's hook reads. */
export const codexGuardFiles = (guard: TaskGuard): RunFile[] => [
  { path: RULES, text: JSON.stringify(denyRules(guard)) },
];

/**
 * Codex's environment for every run. codex-acp starts each turn with a sandbox policy of its own whose network is off
 * (and CODEX_CONFIG cannot change that), and webhand needs the network, so the run is in codex's `agent-full-access`
 * mode. A guarded run's expected answers are then denied by a PreToolUse hook given in CODEX_CONFIG: an unguarded run
 * has no hook. Codex runs a hook only when its hash is trusted (`hooks.state`); `hash` is what codex itself reports
 * for this hook (`hooks/list`).
 */
export function codexEnv(dir: string, guarded: boolean, hash: string | null): Record<string, string> {
  const env: Record<string, string> = { INITIAL_AGENT_MODE: "agent-full-access" };
  if (!guarded) return env;
  if (!hash) throw new Error("codex did not report the guard hook's hash");
  const config = {
    hooks: {
      PreToolUse: [{ matcher: CODEX_MATCHER, hooks: [{ type: "command", command: codexHookCommand(dir) }] }],
      state: { [HOOK_KEY]: { trusted_hash: hash } },
    },
  };
  return { ...env, CODEX_CONFIG: JSON.stringify(config) };
}

/** The `-c` override with which `codex app-server` is asked for the hash of the guard hook. */
export const codexHookOverride = (dir: string) =>
  `hooks.PreToolUse=[{matcher=${JSON.stringify(CODEX_MATCHER)},hooks=[{type="command",command=${JSON.stringify(codexHookCommand(dir))}}]}]`;

/** The environment of a pi run that has the guard's files in `dir`. */
export const piGuardEnv = (dir: string): Record<string, string> => ({ PI_ACP_PI_COMMAND: join(dir, PI_COMMAND) });
