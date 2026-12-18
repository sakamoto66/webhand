import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { planRequest } from "../src/service/do-plan-request.ts";
import { refreshFacts, siteKnowledge } from "../src/service/knowledge.ts";
import { SiteMemory } from "../src/storage/memory.ts";
import { defaultMemoryDir } from "../src/storage/memory-shape.ts";
import { saveSite } from "../src/storage/playbook.ts";
import type * as session from "../src/storage/session.ts";
import { tmpPath } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const URL = "https://shop.example.com/cart";

function state(facts: string[] = []): session.State {
  return {
    plan: { goal: "Place the order", ...(facts.length ? { service: { description: "Shop", facts } } : {}) },
    page: { url: URL, title: "Cart", actions: [], text: "" },
  } as unknown as session.State;
}

function remember(): void {
  const memory = new SiteMemory(defaultMemoryDir());
  memory.record({ from: URL, to: "https://shop.example.com/done", kind: "click", label: "Place order", changed: true });
  memory.confirm([
    { url: URL, to: "https://shop.example.com/done", kind: "click", action: "Place order", page_changed: true },
  ] as never);
  memory.recordLesson(URL, "The order button is below the terms");
}

test("without facts or memory the plan request has no site_knowledge and does not mention it", () => {
  expect(planRequest(state()).site_knowledge).toBeUndefined();
  expect(planRequest(state()).format.join("\n")).not.toContain("site_knowledge");
});

test("a checklist request carries the facts, and no record from earlier runs", () => {
  remember();
  const knowledge = planRequest(state(["Dates are DD/MM/YYYY"])).site_knowledge;
  expect(knowledge?.facts).toEqual(["Dates are DD/MM/YYYY"]);
  expect(knowledge?.worked).toBeUndefined();
  expect(JSON.stringify(knowledge)).not.toContain("below the terms");
  expect(planRequest(state(["f"])).format.join("\n")).toContain("site_knowledge");
});

test("after a stop the host also gets what worked before; the opt-outs leave it out", () => {
  remember();
  const knowledge = siteKnowledge(state(["f"]), { stopped: true });
  expect(knowledge?.worked?.map((one) => one.label)).toEqual(["Place order"]);
  expect(knowledge?.note).toContain("Trust the page first");
  expect(JSON.stringify(knowledge)).not.toContain("below the terms");
  vi.stubEnv("WIZ_BROWSER_MEMORY_USE", "0");
  expect(siteKnowledge(state(["f"]), { stopped: true })?.worked).toBeUndefined();
  vi.stubEnv("WIZ_BROWSER_PLAN_KNOWLEDGE", "0");
  expect(siteKnowledge(state(["f"]), { stopped: true })).toBeUndefined();
});

test("the facts of the page a session is on now are added; the ones it had stay", () => {
  const cwd = tmpPath();
  mkdirSync(join(cwd, ".wiz-browser"), { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  saveSite({
    site: "shop",
    title: "Shop",
    description: "",
    status: "approved",
    base_url: "https://shop.example.com/",
    domains: ["shop.example.com"],
    pages: [],
    facts: ["Terms first"],
  });
  const moved = state(["From the start page"]);
  refreshFacts(moved);
  expect(moved.plan.service.facts).toEqual(["From the start page", "Terms first"]);
});

test("a lesson is remembered; a note only guides the run", async () => {
  const { applySessionUpdates } = await import("../src/service/do-session.ts");
  const memory = new SiteMemory();
  applySessionUpdates(state(), { note: "Only two guests this time" } as never);
  expect(memory.candidates(URL)).toEqual([]);
  applySessionUpdates(state(), { lesson: "Dates are DD/MM/YYYY" } as never);
  expect(memory.candidates(URL)).toEqual(["Dates are DD/MM/YYYY"]);
});
