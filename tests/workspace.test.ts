import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import * as workspace from "../src/core/workspace.ts";
import { userPlaybooksDir } from "../src/storage/playbook.ts";
import * as session from "../src/storage/session.ts";
import { inDirectory, tmpPath } from "./helpers.ts";

test("everything of the user lives under the workspace", () => {
  const dir = tmpPath();
  vi.stubEnv("WEBHAND_HOME", dir);
  expect(userPlaybooksDir()).toBe(join(dir, "playbooks"));
  expect(session.home()).toBe(join(dir, "state"));
});

test("the project folder is the nearest .webhand from the current directory up", () => {
  const project = realpathSync(tmpPath());
  mkdirSync(join(project, ".webhand"));
  mkdirSync(join(project, "a", "b"), { recursive: true });
  expect(workspace.projectRoot(join(project, "a", "b"))).toBe(join(project, ".webhand"));
  const inner = join(project, "a", ".webhand");
  mkdirSync(inner);
  expect(workspace.projectRoot(join(project, "a", "b"))).toBe(inner);
});

test("without a project folder, a new one goes to the current directory outside git", () => {
  const dir = realpathSync(tmpPath());
  expect(workspace.projectRoot(dir)).toBeNull();
  expect(workspace.projectWriteRoot(dir)).toBe(join(dir, ".webhand"));
});

test("the user folder is never taken for a project folder", () => {
  const dir = realpathSync(tmpPath());
  vi.stubEnv("WEBHAND_HOME", join(dir, ".webhand"));
  mkdirSync(join(dir, ".webhand"));
  expect(workspace.projectRoot(dir)).toBeNull();
});

test("scopes are read project first", async () => {
  const project = realpathSync(tmpPath());
  mkdirSync(join(project, ".webhand"));
  await inDirectory(project, () => {
    expect(workspace.roots().map((r) => r.scope)).toEqual(["project", "user"]);
    expect(workspace.scopeRoot("project")).toBe(join(project, ".webhand"));
    expect(workspace.scopeRoot("user")).toBe(workspace.home());
  });
});
