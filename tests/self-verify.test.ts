/** DONE is checked against page state in code before Jev judges the remaining bare claims. No model or Chrome. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type Actor, runAgent } from "../src/agent/index.ts";
import { Recorder } from "../src/core/metrics.ts";
import { Decision, type Page, type Plan } from "../src/core/types.ts";
import { tmpPath } from "./helpers.ts";

const INC = { id: "i", kind: "click", label: "Increase quantity", node: 2 };
const ORDER = { id: "c", kind: "click", label: "Place order", node: 3 };

function world(quantity = "2", text = "Notebook") {
  let shown = quantity;
  let pageText = text;
  const acts: string[] = [];
  const browser: Actor = {
    observe: async () =>
      ({
        url: "u",
        title: "t",
        text: pageText,
        actions: [{ id: "f", kind: "fill", label: "Quantity", node: 1, role: "spinbutton", value: shown }, INC, ORDER],
        marker: acts.length,
      }) as Page,
    fresh: async () => true,
    act: async (action: Page) => {
      acts.push(action.label);
      if (action.label === "Increase quantity") shown = String(Number(shown) + 1);
      if (action.label === "Place order") pageText = "Order placed";
    },
  };
  return { browser, acts, shown: () => shown };
}

function recorder() {
  const rec = new Recorder(join(tmpPath(), "run.jsonl"));
  return {
    rec,
    events: () =>
      readFileSync(rec.path, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .filter((e) => e.type === "self_verify"),
  };
}

const plan = (over: Partial<Plan>): Plan => ({ goal: "g", steps: [], values: [], ...over });

test("a numeric mismatch rejects DONE even when Jev would judge the bare claim met", async () => {
  const { browser, acts } = world("2");
  const claimCalls: string[][] = [];
  let chooses = 0;
  const policy = {
    name: "jev",
    calls: [],
    config: () => ({}),
    choose: async () => {
      chooses++;
      if (chooses === 1) return new Decision("DONE");
      if (chooses === 2) return new Decision("CLICK", INC);
      return new Decision("DONE");
    },
    verifyClaims: async (_page: Page, _plan: Plan, claims: string[]) => {
      claimCalls.push([...claims]);
      return new Map(claims.map((c) => [c, "MET" as const]));
    },
  };
  const { rec, events } = recorder();
  const result = await runAgent(
    browser,
    policy,
    plan({ values: [{ label: "Quantity", value: "3" }], expects: ["Order placed"] }),
    rec,
  );
  rec.close();
  expect(result.outcome).toBe("GOAL_REPORTED");
  expect(acts).toEqual(["Increase quantity"]);
  // The first DONE was rejected by the mismatch predicate before Jev was asked;
  // Jev saw the bare claim only on the final DONE.
  expect(claimCalls).toEqual([["Order placed"]]);
  expect(events()).toEqual([
    expect.objectContaining({ met: 0, unmet: 1, unknown: 0 }),
    expect.objectContaining({ met: 1, unmet: 0, unknown: 0 }),
  ]);
});

test("a deterministic field predicate gates DONE and needs no Jev call when it is the only expectation", async () => {
  const { browser, acts } = world("2");
  let chooses = 0;
  let claimCalls = 0;
  const policy = {
    name: "jev",
    calls: [],
    config: () => ({}),
    choose: async () => {
      chooses++;
      if (chooses === 1) return new Decision("DONE");
      if (chooses === 2) return new Decision("CLICK", INC);
      return new Decision("DONE");
    },
    verifyClaims: async () => {
      claimCalls++;
      return new Map();
    },
  };
  const { rec } = recorder();
  const result = await runAgent(browser, policy, plan({ expects: ["field:Quantity=3"] }), rec);
  rec.close();
  expect(result.outcome).toBe("GOAL_REPORTED");
  expect(acts).toEqual(["Increase quantity"]);
  expect(claimCalls).toBe(0);
});

test("passing predicates are not sent to Jev; only bare claims are", async () => {
  const { browser, acts } = world("3");
  const claimCalls: string[][] = [];
  const policy = {
    name: "jev",
    calls: [],
    config: () => ({}),
    choose: async () => new Decision("DONE"),
    verifyClaims: async (_page: Page, _plan: Plan, claims: string[]) => {
      claimCalls.push([...claims]);
      return new Map(claims.map((c) => [c, "MET" as const]));
    },
  };
  const { rec } = recorder();
  const result = await runAgent(browser, policy, plan({ expects: ["field:Quantity=3", "Order placed"] }), rec);
  rec.close();
  expect(result.outcome).toBe("GOAL_REPORTED");
  expect(acts).toEqual([]);
  expect(claimCalls).toEqual([["Order placed"]]);
});

test("an inconclusive predicate does not reject DONE, and needs no Jev policy", async () => {
  const { browser, acts } = world("2");
  let chooses = 0;
  const policy = {
    name: "scripted",
    calls: [],
    config: () => ({}),
    choose: async () => {
      chooses++;
      return new Decision("DONE");
    },
  };
  const { rec } = recorder();
  const result = await runAgent(browser, policy, plan({ expects: ["field:Missing=3"] }), rec);
  rec.close();
  expect(result.outcome).toBe("GOAL_REPORTED");
  expect(chooses).toBe(1);
  expect(acts).toEqual([]);
});

test("a text predicate that fails on a fully seen page rejects DONE until it passes", async () => {
  const { browser, acts } = world("3", "Notebook");
  let chooses = 0;
  const policy = {
    name: "jev",
    calls: [],
    config: () => ({}),
    choose: async () => {
      chooses++;
      if (chooses === 1) return new Decision("DONE");
      if (chooses === 2) return new Decision("CLICK", ORDER);
      return new Decision("DONE");
    },
  };
  const { rec } = recorder();
  const result = await runAgent(browser, policy, plan({ expects: ["text:Order placed"] }), rec);
  rec.close();
  expect(result.outcome).toBe("GOAL_REPORTED");
  expect(acts).toEqual(["Place order"]);
});

test("two rejections let DONE through even when the mismatch remains", async () => {
  const { browser, acts } = world("2");
  let chooses = 0;
  const policy = {
    name: "jev",
    calls: [],
    config: () => ({}),
    choose: async () => {
      chooses++;
      return new Decision("DONE");
    },
  };
  const { rec } = recorder();
  const result = await runAgent(
    browser,
    policy,
    plan({ values: [{ label: "Quantity", value: "3" }], expects: ["Order placed"] }),
    rec,
  );
  rec.close();
  expect(result.outcome).toBe("GOAL_REPORTED");
  expect(chooses).toBe(3);
  expect(acts).toEqual([]);
});
