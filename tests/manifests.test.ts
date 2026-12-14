import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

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
