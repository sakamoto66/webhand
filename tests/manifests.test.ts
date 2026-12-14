import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const readJson = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, "utf8"));

test("package.json and every plugin manifest share the same version and name", () => {
  const pkg = readJson("package.json");
  for (const path of [".claude-plugin/plugin.json", ".antigravity-plugin/plugin.json", ".codex-plugin/plugin.json"]) {
    const manifest = readJson(path);
    expect(manifest.name, path).toBe(pkg.name);
    expect(manifest.version, path).toBe(pkg.version);
  }
});

test("MCP configs (.mcp.json and mcp_config.json) declare webhand mcp at the package version", () => {
  const pkg = readJson("package.json") as { version: string };
  for (const path of [".mcp.json", "mcp_config.json"]) {
    const cfg = readJson(path) as { mcpServers: { webhand: { command: string; args: string[] } } };
    expect(cfg.mcpServers.webhand.command, path).toBe("npx");
    expect(cfg.mcpServers.webhand.args, path).toEqual(["-y", `webhand@${pkg.version}`, "mcp"]);
  }
});

test("marketplace and hook configs are valid JSON and reference existing paths", () => {
  expect(readJson(".claude-plugin/marketplace.json").name).toBe("webhand");
  expect(readJson(".agents/plugins/marketplace.json").name).toBe("webhand");
  const claudeHooks = readJson("hooks/hooks.json") as { hooks: { PreToolUse: unknown[] } };
  expect(claudeHooks.hooks.PreToolUse.length).toBeGreaterThan(0);
  const agyHooks = readJson("hooks.json") as { "webhand-allow-control": { PreToolUse: unknown[] } };
  expect(agyHooks["webhand-allow-control"].PreToolUse.length).toBeGreaterThan(0);
});

test("research skills live in .agents/skills and are symlinked from .claude/skills", () => {
  const agentSkills = readdirSync(".agents/skills").sort();
  const claudeSkills = readdirSync(".claude/skills").sort();
  expect(agentSkills.length).toBeGreaterThan(0);
  expect(claudeSkills).toEqual(agentSkills);
  for (const name of agentSkills) {
    expect(lstatSync(join(".claude/skills", name)).isSymbolicLink(), name).toBe(true);
    expect(readFileSync(join(".claude/skills", name, "SKILL.md"), "utf8")).toBe(
      readFileSync(join(".agents/skills", name, "SKILL.md"), "utf8"),
    );
  }
});

test("skills/webhand/SKILL.md is compact (< 4KB) and documents MCP tools", () => {
  const path = "skills/webhand/SKILL.md";
  expect(statSync(path).size).toBeLessThan(4096);
  const skill = readFileSync(path, "utf8");
  for (const tool of [
    "browser_do",
    "browser_read",
    "browser_act",
    "browser_verify",
    "browser_inspect",
    "browser_playbook",
    "browser_session",
  ]) {
    expect(skill).toContain(tool);
  }

  const teachPath = "skills/webhand-teach/SKILL.md";
  expect(statSync(teachPath).size).toBeLessThan(4096);
  const teachSkill = readFileSync(teachPath, "utf8");
  for (const term of ["browser_playbook", "record_start", "record_stop", "from_log"]) {
    expect(teachSkill).toContain(term);
  }
});
