/** What the host files share: the isolation text every host says, and the small helpers of the guard files. */

import { resolve } from "node:path";
import type { AgentName, Isolation } from "../types.ts";

/** Where a run's guard rules are written, by path in its working directory. */
export const RULES = ".webhand-guard/rules.json";

/** A path in a shell command or a command line as one word. */
export const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The script of the guard that a host runs itself (agents/<tool>/guard.ts), as an absolute path. */
export const guardScript = (tool: string) => resolve(import.meta.dirname, tool, "guard.ts");

/** The slash command that starts a skill, for the hosts that write it `/NAME`. */
export const slash = (name: string) => `/${name}`;

export const ALWAYS = {
  env: "the child gets a named set of variables (system, host config folders, proxy, Jev key, *_API_KEY); how the host signs in is left to its tool",
  cwd: "the run has a working directory of its own, a copy of the checkout without its instruction files, tests and docs",
};

/** What no host can be told through acpx 0.24.0. */
export const NEVER = {
  tools: "the host's tool set is not narrowed (no --tools)",
  permission_mode: "permissions are all granted by acpx (--approve-all), not the host's auto mode",
  ask_user_question: "no automatic answer: a question ends the turn, and the run is marked needs_input",
  mcp: "the host's MCP servers are not cut off (no --strict-mcp-config)",
};

const notEnforced = (what: string) => ({
  user_settings: `${what}: the host's user settings are not cut off`,
  user_instructions: `${what}: the user's instruction files are not cut off`,
  guard: `${what}: files the task must not read are not denied`,
  skills_scope: `${what}: the host may also read skills outside the run's working directory`,
});

/**
 * The isolation of a host that is given only the guard of its own files. `guard` says how it denies what the task
 * names, or is absent for a host that cannot; `extra` is what else this host does not separate, in the order it comes.
 */
export function plainIsolation(
  name: AgentName,
  guard: string | undefined,
  extra: Record<string, string> = {},
): (guarded: boolean) => Isolation {
  return (guarded) => {
    const denies = guarded && guard !== undefined;
    const { guard: notDenied, ...others } = notEnforced(name);
    return {
      applied: { ...ALWAYS, ...(denies ? { guard } : {}) },
      not_applied: {
        ...NEVER,
        ...extra,
        ...others,
        ...(denies ? {} : { guard: guarded ? notDenied : "the task has no guard" }),
      },
    };
  };
}
