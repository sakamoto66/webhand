import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { adoptLegacyEnv } from "../src/core/legacy.ts";
import * as workspace from "../src/core/workspace.ts";
import { tmpPath } from "./helpers.ts";

/** A person's home with no WIZ_BROWSER_HOME set, so the default folder is used. */
function fakeHome(): string {
  const dir = realpathSync(tmpPath());
  vi.stubEnv("HOME", dir);
  vi.stubEnv("WIZ_BROWSER_HOME", "");
  return dir;
}

test("an old WEBHAND_ name is copied to the new name, and the new name wins when both are set", () => {
  const env: NodeJS.ProcessEnv = { WEBHAND_ENGINE: "chrome", WEBHAND_HAR: "1", WIZ_BROWSER_HAR: "0", OTHER: "x" };
  expect(adoptLegacyEnv(env)).toEqual(["WEBHAND_ENGINE"]);
  expect(env.WIZ_BROWSER_ENGINE).toBe("chrome");
  expect(env.WIZ_BROWSER_HAR).toBe("0");
  expect(env.OTHER).toBe("x");
});

test("with no old names there is nothing to adopt", () => {
  const env: NodeJS.ProcessEnv = { WIZ_BROWSER_ENGINE: "chrome" };
  expect(adoptLegacyEnv(env)).toEqual([]);
  expect(env).toEqual({ WIZ_BROWSER_ENGINE: "chrome" });
});

test("a ~/.webhand from before the rename is moved whole, saved sign-ins included", () => {
  const dir = fakeHome();
  mkdirSync(join(dir, ".webhand", "state", "auth"), { recursive: true });
  writeFileSync(join(dir, ".webhand", "state", "auth", "site.json"), "login");
  const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);

  expect(workspace.home()).toBe(join(dir, ".wiz-browser"));
  expect(readFileSync(join(dir, ".wiz-browser", "state", "auth", "site.json"), "utf8")).toBe("login");
  expect(existsSync(join(dir, ".webhand"))).toBe(false);
  expect(write).toHaveBeenCalledTimes(1);
  expect(String(write.mock.calls[0]?.[0])).not.toContain("login");

  // Once moved, the next call changes nothing and says nothing.
  expect(workspace.home()).toBe(join(dir, ".wiz-browser"));
  expect(write).toHaveBeenCalledTimes(1);
});

test("when both folders exist, the new one is used and the old one is left alone", () => {
  const dir = fakeHome();
  mkdirSync(join(dir, ".webhand"));
  mkdirSync(join(dir, ".wiz-browser"));
  writeFileSync(join(dir, ".webhand", "keep.txt"), "old");

  expect(workspace.home()).toBe(join(dir, ".wiz-browser"));
  expect(readFileSync(join(dir, ".webhand", "keep.txt"), "utf8")).toBe("old");
});

test("with neither folder, nothing is created by asking for the home", () => {
  const dir = fakeHome();
  expect(workspace.home()).toBe(join(dir, ".wiz-browser"));
  expect(existsSync(join(dir, ".wiz-browser"))).toBe(false);
  expect(existsSync(join(dir, ".webhand"))).toBe(false);
});

test("WIZ_BROWSER_HOME is never migrated from", () => {
  const dir = fakeHome();
  mkdirSync(join(dir, ".webhand"));
  const custom = join(dir, "custom");
  vi.stubEnv("WIZ_BROWSER_HOME", custom);
  expect(workspace.home()).toBe(custom);
  expect(existsSync(join(dir, ".webhand"))).toBe(true);
});

test.skipIf(process.getuid?.() === 0)("when the move fails, the old folder stays in use, untouched", () => {
  const dir = fakeHome();
  mkdirSync(join(dir, ".webhand"));
  writeFileSync(join(dir, ".webhand", "keep.txt"), "old");
  chmodSync(dir, 0o500); // the home cannot get a new entry, so the rename fails
  try {
    expect(workspace.home()).toBe(join(dir, ".webhand"));
    expect(readFileSync(join(dir, ".webhand", "keep.txt"), "utf8")).toBe("old");
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("a project's .webhand/ is still read, and .wiz-browser/ wins in the same directory", () => {
  const project = realpathSync(tmpPath());
  mkdirSync(join(project, ".webhand"));
  expect(workspace.projectRoot(project)).toBe(join(project, ".webhand"));
  mkdirSync(join(project, ".wiz-browser"));
  expect(workspace.projectRoot(project)).toBe(join(project, ".wiz-browser"));
});
