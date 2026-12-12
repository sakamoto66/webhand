/**
 * The hosts a batch can start, as rows of one table: acpx starts them all the same way (batch/acpx.ts). A row says how
 * acpx names the host, how its skill is called, and which parts of the user's setup a run can leave out of it.
 */

import { CLAUDE_ADAPTER, CODEX_ADAPTER } from "../acpx.ts";
import { agyGuardFiles, codexEnv, codexGuardFiles, opencodeGuardFiles, piGuardEnv, piGuardFiles } from "../guard.ts";
import type { AgentAdapter, AgentName, Isolation } from "../types.ts";

const ALWAYS = {
  env: "the child gets a named set of variables (system, host config folders, proxy, Jev key, *_API_KEY); how the host signs in is left to its tool",
  cwd: "the run has a working directory of its own, a copy of the checkout without its instruction files, tests and docs",
};

/** What no host can be told through acpx 0.24.0. */
const NEVER = {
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

function claudeIsolation(guarded: boolean, full: boolean): Isolation {
  return {
    applied: {
      ...ALWAYS,
      user_settings: "settingSources is project and local only: ~/.claude/settings.json is not read",
      user_instructions: "claudeMdExcludes names ~/.claude/**",
      skills_scope: "only the run's .claude/skills are listed (user and plugin skills are not)",
      auto_memory: "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1",
      ...(guarded ? { guard: "permissions.deny in the run's .claude/settings.json" } : {}),
      ...(full ? {} : { bundled_skills: "disableBundledSkills in the run's .claude/settings.json" }),
    },
    not_applied: NEVER,
  };
}

/** What a host that is given the guard through files in its working directory says of it, by host. */
const GUARDS: Partial<Record<AgentName, string>> = {
  agy: "a PreToolUse hook in the run's .agents/hooks.json denies the answer files and other runs' records",
  opencode: "permission.read and permission.bash deny rules in the run's opencode.json",
  codex:
    "a PreToolUse hook in CODEX_CONFIG (trusted by its hash) blocks the tool calls that name the answer files or other runs' records",
  pi: "an extension (-e, through PI_ACP_PI_COMMAND) blocks the tool calls that name the answer files or other runs' records",
};

function otherIsolation(name: AgentName): (guarded: boolean, full: boolean) => Isolation {
  return (guarded) => {
    const guard = GUARDS[name];
    const denies = guarded && guard !== undefined;
    const { guard: notDenied, ...others } = notEnforced(name);
    return {
      applied: { ...ALWAYS, ...(denies ? { guard } : {}) },
      not_applied: {
        ...NEVER,
        ...(name === "codex"
          ? {
              sandbox:
                "codex runs in its agent-full-access mode: codex-acp's own sandbox has no network, which webhand needs",
            }
          : {}),
        ...others,
        ...(denies ? {} : { guard: guarded ? notDenied : "the task has no guard" }),
      },
    };
  };
}

const simple = (
  name: AgentName,
  options: Pick<
    AgentAdapter,
    "defaultModel" | "confirmed" | "launch" | "skill" | "guardFiles" | "guardEnv" | "hostEnv"
  >,
) => ({
  name,
  profile: () => "full" as const,
  isolation: otherIsolation(name),
  ...options,
});

const slash = (name: string) => `/${name}`;

const ADAPTERS: Record<AgentName, AgentAdapter> = {
  claude: {
    name: "claude",
    defaultModel: "haiku",
    confirmed: true,
    profile: (full) => (full ? "full" : "lean"),
    launch: () => ({
      args: ["--agent", `npx -y ${CLAUDE_ADAPTER}`],
      adapter: CLAUDE_ADAPTER,
      pinned: true,
      host: null,
    }),
    skill: slash,
    isolation: claudeIsolation,
  },
  // `confirmed` is true only for a host a batch has run a task through (claude and codex). Codex's adapter is named
  // exactly; pi's is the range acpx 0.24.0 carries, and pi is not run on the research machine (no login).
  codex: simple("codex", {
    defaultModel: null,
    confirmed: true,
    launch: () => ({
      args: ["--agent", `npx -y ${CODEX_ADAPTER}`],
      adapter: CODEX_ADAPTER,
      pinned: true,
      host: null,
    }),
    guardFiles: codexGuardFiles,
    hostEnv: async (dir, guarded, deps) => codexEnv(dir, guarded, guarded ? await deps.codexHookHash(dir) : null),
    skill: slash,
  }),
  pi: simple("pi", {
    defaultModel: null,
    confirmed: false,
    launch: () => ({ args: ["pi"], adapter: "pi-acp@^0.0.33 (acpx's, unpinned)", pinned: false, host: null }),
    skill: (name) => `/skill:${name}`,
    guardFiles: piGuardFiles,
    guardEnv: piGuardEnv,
  }),
  // The host's own ACP server, by command: acpx's names for these two do not start on the research machine.
  agy: simple("agy", {
    defaultModel: "gemini-4-hydrogen-low",
    confirmed: false,
    launch: (deps) => ({
      args: ["--agent", "agy acp"],
      adapter: "agy acp",
      pinned: false,
      host: deps.hostVersion("agy"),
    }),
    skill: slash,
    guardFiles: agyGuardFiles,
  }),
  opencode: simple("opencode", {
    defaultModel: null,
    confirmed: false,
    launch: (deps) => {
      const bin = deps.which("opencode");
      if (!bin) throw new Error("opencode is not on PATH");
      return {
        args: ["--agent", `${bin} acp`],
        adapter: "opencode acp",
        pinned: false,
        host: deps.hostVersion("opencode"),
      };
    },
    skill: slash,
    guardFiles: opencodeGuardFiles,
  }),
};

/** The agents --agent accepts, in the order the usage line lists them. */
export const AGENT_CHOICES = Object.keys(ADAPTERS) as AgentName[];

/** The adapter named by --agent, or null when the name is not one of AGENT_CHOICES. */
export function agentFor(id: string): AgentAdapter | null {
  return Object.hasOwn(ADAPTERS, id) ? ADAPTERS[id as AgentName] : null;
}
