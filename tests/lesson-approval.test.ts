import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { executePlaybook } from "../src/service/playbook.ts";
import { SiteMemory } from "../src/storage/memory.ts";
import { listSites, matchPlaybooks, saveSite } from "../src/storage/playbook.ts";
import { tmpPath } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

function project(): string {
  const cwd = tmpPath();
  mkdirSync(join(cwd, ".wiz-browser"), { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  return cwd;
}

const URL_ = "http://localhost:3000/cart";

test("an approved candidate becomes a fact of a new site profile, and the others stay candidates", async () => {
  project();
  const memory = new SiteMemory();
  memory.recordLesson(URL_, "Dates are DD/MM/YYYY");
  memory.recordLesson(URL_, "Another one");

  await executePlaybook({ action: "approve", url: URL_, lesson: "Dates are DD/MM/YYYY" });
  expect(matchPlaybooks(URL_).domainFacts).toEqual(["Dates are DD/MM/YYYY"]);
  // The new profile changes the local page's key; the other candidate is still found.
  expect(memory.candidates(URL_)).toEqual(["Another one"]);

  await executePlaybook({ action: "approve", url: URL_, lesson: "Another one" });
  expect(matchPlaybooks(URL_).domainFacts).toEqual(["Dates are DD/MM/YYYY", "Another one"]);
  expect(listSites()).toHaveLength(1);
});

test("a rejected candidate is gone, and only a recorded one can be approved", async () => {
  project();
  new SiteMemory().recordLesson(URL_, "Wrong");
  await expect(executePlaybook({ action: "approve", url: URL_, lesson: "Never recorded" })).rejects.toThrow(
    "No candidate lesson",
  );
  await executePlaybook({ action: "memory", clear: true, url: URL_, lesson: "Wrong" });
  expect(new SiteMemory().candidates(URL_)).toEqual([]);
  expect(listSites()).toEqual([]);
});

test("approving a lesson does not approve an unread draft profile", async () => {
  project();
  new SiteMemory().recordLesson(URL_, "Lesson");
  saveSite({
    site: "shop",
    title: "Shop",
    description: "",
    status: "draft",
    base_url: "http://localhost:3000/",
    domains: ["localhost:3000"],
    pages: [],
    facts: ["Unread"],
  });
  await expect(executePlaybook({ action: "approve", url: URL_, lesson: "Lesson" })).rejects.toThrow("is a draft");
});
