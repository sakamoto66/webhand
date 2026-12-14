import { lstatSync, readdirSync, readFileSync } from "node:fs";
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
