/** Verifies starter Playbooks, site profiles, sample CSV, and repo `.wiz-browser/playbooks/` parse cleanly and follow safety rules. */

import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  detectLegacyServices,
  fillParams,
  listPlaybooks,
  listSites,
  loadBatchInputRows,
  loadPlaybook,
  loadSite,
  userPlaybooksDir,
} from "../src/storage/playbook.ts";
import { ROOT } from "./helpers.ts";

test("starter playbooks, site profiles, and sample CSV under examples/playbooks/ are valid, draft-only, and domain-scoped", () => {
  const examplesDir = join(ROOT, "examples", "playbooks");
  const userDir = userPlaybooksDir();
  mkdirSync(userDir, { recursive: true });
  cpSync(join(examplesDir, "hotel-planisphere"), join(userDir, "hotel-planisphere"), { recursive: true });
  cpSync(join(examplesDir, "internal-form"), join(userDir, "internal-form"), { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(process.env.WIZ_BROWSER_HOME as string);

  const hotelSite = loadSite("hotel-planisphere");
  expect(hotelSite).not.toBeNull();
  expect(hotelSite?.status).toBe("draft");
  expect(hotelSite?.domains).toEqual(["hotel-example-site.takeyaqa.dev"]);
  expect(hotelSite?.pages.length).toBeGreaterThanOrEqual(2);

  const hotel = loadPlaybook("hotel-planisphere/reserve");
  expect(hotel).not.toBeNull();
  expect(hotel?.status).toBe("draft");
  expect(hotel?.domains).toEqual(["hotel-example-site.takeyaqa.dev"]);
  expect(hotel?.allowed_domains).toEqual([]);
  expect(listPlaybooks().some((p) => p.id.includes("_site"))).toBe(false);

  const internal = loadPlaybook("internal-form/submit");
  expect(internal).not.toBeNull();
  expect(internal?.status).toBe("draft");
  expect(internal?.domains).toEqual(["portal.example.internal", "sso.example.internal"]);
  expect(internal?.allowed_domains).toEqual(["portal.example.internal", "sso.example.internal"]);
  expect(internal?.steps[0]).toMatch(/^\[person\]/);

  const rows = loadBatchInputRows(join(examplesDir, "hotel-planisphere", "guests.sample.csv"));
  expect(rows.length).toBeGreaterThanOrEqual(2);
  for (const row of rows) {
    const filled = hotel?.steps.map((s) => fillParams(s, row)) ?? [];
    expect(filled.join(" ")).not.toContain("{");
  }
});

test("repository .wiz-browser/playbooks/ contains migrated sites and playbooks with no legacy services/", () => {
  expect(detectLegacyServices(ROOT)).toEqual([]);
  expect(listSites(ROOT).map((s) => s.site)).toEqual(["hotel", "hotel-site", "kinari"]);
  expect(loadSite("kinari", ROOT)?.status).toBe("approved");
  expect(loadSite("hotel", ROOT)?.status).toBe("approved");
  expect(loadSite("hotel-site", ROOT)?.status).toBe("approved");

  const filterPb = loadPlaybook("hotel/filter", ROOT);
  expect(filterPb?.status).toBe("draft");
  expect(filterPb?.focus).toEqual(["main/form", "main"]);
  expect(filterPb?.skip).toEqual(["header"]);

  const reservePb = loadPlaybook("hotel-site/reserve", ROOT);
  expect(reservePb?.status).toBe("approved");
  expect(reservePb?.checks).toEqual(["text:予約を完了しました"]);
});
