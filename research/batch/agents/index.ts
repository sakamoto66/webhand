/**
 * The hosts a batch can start, as rows of one table: acpx starts them all the same way (batch/acpx.ts). A row says how
 * acpx names the host, how its skill is called, and which parts of the user's setup a run can leave out of it.
 */

import { CLAUDE_ADAPTER } from "../acpx.ts";
import type { AgentAdapter, AgentName, Isolation } from "../types.ts";

const ALWAYS = {
  api_keys:
    "the child gets a named set of variables (system, host config folders, proxy, Jev key) and no model API key",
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

function otherIsolation(name: string): (guarded: boolean, full: boolean) => Isolation {
  return (guarded) => ({
    applied: ALWAYS,
    not_applied: { ...NEVER, ...notEnforced(name), ...(guarded ? {} : { guard: "the task has no guard" }) },
  });
}

const simple = (name: AgentName, options: Pick<AgentAdapter, "defaultModel" | "confirmed" | "launch" | "skill">) => ({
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
  // acpx names these two; their adapters are the ranges acpx 0.24.0 carries. Not run on the research machine (no login).
  // `confirmed` is true only for a host a batch has run a task through: agy and opencode started under acpx in a probe.
  codex: simple("codex", {
    defaultModel: null,
    confirmed: false,
    launch: () => ({
      args: ["codex"],
      adapter: "@agentclientprotocol/codex-acp@^1.1.5 (acpx's, unpinned)",
      pinned: false,
      host: null,
    }),
    skill: slash,
  }),
  pi: simple("pi", {
    defaultModel: null,
    confirmed: false,
    launch: () => ({ args: ["pi"], adapter: "pi-acp@^0.0.33 (acpx's, unpinned)", pinned: false, host: null }),
    skill: (name) => `/skill:${name}`,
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
  }),
};

/** The agents --agent accepts, in the order the usage line lists them. */
export const AGENT_CHOICES = Object.keys(ADAPTERS) as AgentName[];

/** The adapter named by --agent, or null when the name is not one of AGENT_CHOICES. */
export function agentFor(id: string): AgentAdapter | null {
  return Object.hasOwn(ADAPTERS, id) ? ADAPTERS[id as AgentName] : null;
}
