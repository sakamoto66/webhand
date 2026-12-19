/** A playbook or site profile that cannot be read is reported instead of being left out silently. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { executePlaybook } from "../src/service/playbook.ts";
import { brokenPlaybooks, listPlaybooks } from "../src/storage/playbook.ts";
import { cli, tmpPath } from "./helpers.ts";

function workspace() {
  const home = tmpPath();
  const dir = join(home, "playbooks");
  mkdirSync(join(dir, "shop"), { recursive: true });
  writeFileSync(join(dir, "good.toml"), 'title = "Good"\n');
  writeFileSync(join(dir, "bad.toml"), 'title = "Bad"\nsecret line = [\n');
  writeFileSync(join(dir, "shop", "_site.toml"), "site =\n");
  vi.stubEnv("WIZ_BROWSER_HOME", home);
  return dir;
}

test("unreadable files are named with the line, without quoting them", () => {
  const dir = workspace();
  const broken = brokenPlaybooks();
  expect(broken).toHaveLength(2);
  expect(broken[0]).toContain(`${join(dir, "bad.toml")} (line 2: `);
  expect(broken[1]).toContain(join(dir, "shop", "_site.toml"));
  expect(broken.join()).not.toContain("secret");
  const ids = listPlaybooks().map((pb) => pb.id);
  expect(ids).toContain("good");
  expect(ids).not.toContain("bad");
});

test("list, a missing id and doctor report them", async () => {
  workspace();
  expect(await executePlaybook({ action: "list" })).toMatchObject({ broken_files: brokenPlaybooks() });
  await expect(executePlaybook({ action: "get", id: "bad" })).rejects.toThrow(/could not be read: .*bad\.toml/);
  const { out } = await cli("doctor", "--json");
  expect(JSON.parse(out).checks).toContainEqual(expect.objectContaining({ name: "broken_playbooks", status: "WARN" }));
});
