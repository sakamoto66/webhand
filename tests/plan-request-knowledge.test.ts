import { afterEach, expect, test, vi } from "vitest";
import { planRequest } from "../src/service/do-plan-request.ts";
import { SiteMemory } from "../src/storage/memory.ts";
import { defaultMemoryDir } from "../src/storage/memory-shape.ts";
import type * as session from "../src/storage/session.ts";

afterEach(() => vi.unstubAllEnvs());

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

test("site facts and operations that worked reach the host; an unapproved lesson does not", () => {
  remember();
  const knowledge = planRequest(state(["Dates are DD/MM/YYYY"])).site_knowledge;
  expect(knowledge?.facts).toEqual(["Dates are DD/MM/YYYY"]);
  expect(JSON.stringify(knowledge)).not.toContain("below the terms");
  expect(knowledge?.worked?.map((one) => one.label)).toEqual(["Place order"]);
  expect(planRequest(state(["f"])).format.join("\n")).toContain("site_knowledge");
  expect(planRequest(state()).format.join("\n")).toContain("site_knowledge");
});

test("WIZ_BROWSER_PLAN_KNOWLEDGE=0 leaves it out; WIZ_BROWSER_MEMORY_USE=0 keeps only the facts", () => {
  remember();
  vi.stubEnv("WIZ_BROWSER_MEMORY_USE", "0");
  expect(planRequest(state(["f"])).site_knowledge).toEqual({ facts: ["f"] });
  vi.stubEnv("WIZ_BROWSER_PLAN_KNOWLEDGE", "0");
  expect(planRequest(state(["f"])).site_knowledge).toBeUndefined();
});

test("a lesson is remembered; a note only guides the run", async () => {
  const { applySessionUpdates } = await import("../src/service/do-session.ts");
  const memory = new SiteMemory();
  applySessionUpdates(state(), { note: "Only two guests this time" } as never);
  expect(memory.candidates(URL)).toEqual([]);
  applySessionUpdates(state(), { lesson: "Dates are DD/MM/YYYY" } as never);
  expect(memory.candidates(URL)).toEqual(["Dates are DD/MM/YYYY"]);
});
