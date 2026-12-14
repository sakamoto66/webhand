/** Verifies starter Playbooks and sample CSV under examples/playbooks/ parse cleanly and follow safety rules. */

import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { fillParams, loadBatchInputRows, loadPlaybook, userPlaybooksDir } from "../src/storage/playbook.ts";
import { ROOT } from "./helpers.ts";

test("starter playbooks and sample CSV under examples/playbooks/ are valid, draft-only, and domain-scoped", () => {
  const examplesDir = join(ROOT, "examples", "playbooks");
  const userDir = userPlaybooksDir();
  mkdirSync(userDir, { recursive: true });
  cpSync(join(examplesDir, "hotel-planisphere"), join(userDir, "hotel-planisphere"), { recursive: true });
  cpSync(join(examplesDir, "internal-form"), join(userDir, "internal-form"), { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(process.env.WEBHAND_HOME as string);

  const hotel = loadPlaybook("hotel-planisphere/reserve");
  expect(hotel).not.toBeNull();
  expect(hotel?.status).toBe("draft");
  expect(hotel?.domains).toEqual(["hotel-example-site.takeyaqa.dev"]);

  const internal = loadPlaybook("internal-form/submit");
  expect(internal).not.toBeNull();
  expect(internal?.status).toBe("draft");
  expect(internal?.domains).toEqual(["portal.example.internal", "sso.example.internal"]);
  expect(internal?.steps[0]).toMatch(/^\[person\]/);

  const rows = loadBatchInputRows(join(examplesDir, "hotel-planisphere", "guests.sample.csv"));
  expect(rows.length).toBeGreaterThanOrEqual(2);
  for (const row of rows) {
    const filled = hotel?.steps.map((s) => fillParams(s, row)) ?? [];
    expect(filled.join(" ")).not.toContain("{");
  }
});
