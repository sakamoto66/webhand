/** Claude Code: started through its acpx adapter, and the only host given its guard and isolation as settings. */

import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter, TaskGuard } from "../../types.ts";
import { ALWAYS, NEVER } from "../shared.ts";

/** acpx 0.24.0's own Claude adapter is `^0.95.0` and npx resolves the range at run time; the batch names it exactly. */
export const CLAUDE_ADAPTER = "@agentclientprotocol/claude-agent-acp@0.95.0";

/** The settings that a Claude Code run reads from its working directory (settingSources: project, local). */
export function claudeSettings(
  env: Record<string, string>,
  guard: TaskGuard | null | undefined,
  full: boolean,
): Record<string, unknown> {
  // `//path` is an absolute path in a permission rule.
  const deny = guard
    ? [
        ...guard.files.map((file) => `Read(/${file})`),
        ...guard.folders.map((folder) => `Read(/${folder}/**)`),
        ...guard.commands.map((pattern) => `Bash(*${pattern.glob}*)`),
      ]
    : [];
  return {
    // The environment goes into the settings too: a project's settings would otherwise override the process's.
    env,
    // Without the user source, ~/.claude/CLAUDE.md can still be found as a project file when a folder is under home.
    claudeMdExcludes: [join(homedir(), ".claude", "**")],
    // Off, so that no "Teach auto mode about your environment?" dialog opens once the work is done.
    skillOverrides: { "auto-mode-setup": "off" },
    ...(guard ? { permissions: { deny } } : {}),
    ...(full ? {} : { disableBundledSkills: true }),
  };
}

export const claude: AgentAdapter = {
  name: "claude",
  defaultModel: "haiku",
  confirmed: true,
  mcp: "acpx",
  profile: (full) => (full ? "full" : "lean"),
  launch: () => ({
    args: ["--agent", `npx -y ${CLAUDE_ADAPTER}`],
    adapter: CLAUDE_ADAPTER,
    pinned: true,
    host: null,
  }),
  settings: claudeSettings,
  keepEnv: ["CLAUDE_CONFIG_DIR"],
  detect: {
    env: (env) => Boolean(env.CLAUDE_CODE_SESSION_ID || env.CLAUDECODE),
    process: /^claude(?:-.*)?$/,
  },
  isolation: (guarded, full) => ({
    applied: {
      ...ALWAYS,
      wiz_browser_mcp: "wiz-browser MCP server is pinned to the run's research wrapper via acpx --mcp-config",
      user_settings: "settingSources is project and local only: ~/.claude/settings.json is not read",
      user_instructions: "claudeMdExcludes names ~/.claude/**",
      skills_scope: "no skills are placed in the run's .claude/skills (MCP-only)",
      auto_memory: "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1",
      ...(guarded ? { guard: "permissions.deny in the run's .claude/settings.json" } : {}),
      ...(full ? {} : { bundled_skills: "disableBundledSkills in the run's .claude/settings.json" }),
    },
    not_applied: NEVER,
  }),
};
