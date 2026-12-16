/** The checklist questions Jev sees: the pick, the done_<id> verdicts, and the state's checklist lines. */

import { expect, test, vi } from "vitest";
import type { Page, Plan } from "../src/core/types.ts";
import { actionSpace, modelState } from "../src/policies/base.ts";
import { JevPolicy } from "../src/policies/jev.ts";
import { chooseQuestions, parseChoice } from "../src/policies/tasks/choose.ts";
import {
  buildExemptionSuggestions,
  buildItemVerdicts,
  buildPickItem,
  parseExemptionSuggestions,
  parseItemVerdicts,
  parsePickItem,
} from "../src/policies/tasks/items.ts";

const PAGE = {
  url: "u",
  title: "t",
  text: "Notebook",
  w: 1280,
  h: 720,
  actions: [{ id: "c", kind: "click", label: "Place order", node: 2 }],
} as Page;

const plan = (over: Partial<Plan> = {}): Plan => ({
  goal: "g",
  steps: [],
  values: [],
  items: [
    { id: "a", what: "Order placed", done_when: "The order is placed." },
    { id: "b", what: "Receipt saved", done_when: "The receipt is saved.", requires: ["a"] },
  ],
  checklist: { done: [] },
  marks: { a: "ready", b: "waiting" },
  ...over,
});

function answer(keys: string[], choice: string, confidence = 0.9) {
  const probabilities: Record<string, number> = {};
  const rest = (1 - confidence) / Math.max(1, keys.length - 1);
  for (const key of keys) probabilities[key] = key === choice ? confidence : rest;
  return { choice, confidence, probabilities };
}

test("the pick question offers only ready items while any are available", () => {
  const questions = buildPickItem(plan()) as {
    item: { criteria: Map<string, string> };
  };
  expect([...questions.item.criteria.keys()]).toEqual(["a", "NONE"]);
  expect(questions.item.criteria.get("a")).toContain("[ready]");
});

test("the pick reads an offered id, or NONE", () => {
  expect(parsePickItem({ item: answer(["a", "NONE"], "a", 0.8) }, plan())).toEqual({ id: "a", confidence: 0.8 });
  expect(parsePickItem({ item: answer(["a", "NONE"], "NONE", 0.8) }, plan())).toEqual({
    id: null,
    confidence: 0.8,
  });
  expect(() => parsePickItem({ item: answer(["a", "NONE"], "b", 0.8) }, plan())).toThrow("Invalid Jev response");
});

test("one done_<id> question per item, read as MET, NOT_MET or UNKNOWN", () => {
  const questions = buildItemVerdicts(plan(), ["a", "b"]);
  expect(Object.keys(questions)).toEqual(["done_a", "done_b"]);
  const verdicts = parseItemVerdicts(
    {
      done_a: answer(["MET", "NOT_MET", "UNKNOWN"], "MET"),
      done_b: answer(["MET", "NOT_MET", "UNKNOWN"], "NOT_MET"),
    },
    ["a", "b"],
  );
  expect([...verdicts]).toEqual([
    ["a", "MET"],
    ["b", "NOT_MET"],
  ]);
});

test("exemption questions are recommendations only and preserve item ids and confidence", () => {
  const questions = buildExemptionSuggestions(plan(), ["a", "b"]);
  expect(Object.keys(questions)).toEqual(["exempt_a", "exempt_b"]);
  const suggestions = parseExemptionSuggestions(
    {
      exempt_a: answer(["EXEMPT", "REQUIRED", "UNKNOWN"], "EXEMPT", 0.8),
      exempt_b: answer(["EXEMPT", "REQUIRED", "UNKNOWN"], "REQUIRED", 0.7),
    },
    ["a", "b"],
  );
  expect(suggestions).toEqual([
    { id: "a", choice: "EXEMPT", confidence: 0.8 },
    { id: "b", choice: "REQUIRED", confidence: 0.7 },
  ]);
});

test("a choose request with ask_done carries the verdicts on the decision", () => {
  const p = plan({ ask_done: ["a"] });
  const [elements, targets, controls] = actionSpace(PAGE.actions);
  const [questions, operations] = chooseQuestions(p, targets, controls, new Map());
  expect(questions.done_a).toBeDefined();
  expect(elements.length).toBe(1);
  const answers = {
    operation: answer(Object.keys(operations), "DONE"),
    done_a: answer(["MET", "NOT_MET", "UNKNOWN"], "MET"),
  };
  const decision = parseChoice(answers, { page: PAGE, targets, operations }, new Map(), new Map(), ["a"]);
  expect(decision.operation).toBe("DONE");
  expect(decision.itemVerdicts?.get("a")).toBe("MET");
});

test("the model state shows the checklist marks and the focused item", () => {
  const state = modelState(PAGE, [], plan({ focus: "a" })) as {
    plan: { checklist: string[]; now: string };
  };
  expect(state.plan.checklist).toEqual([
    "[ready] a Order placed — done when: The order is placed.",
    "[waiting] b Receipt saved — done when: The receipt is saved. (after: a; waiting on: a)",
  ]);
  expect(state.plan.now).toBe("a Order placed — done when: The order is placed.");
});

test("JevPolicy.pickItem sends the pick question over the checklist state", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "test");
  const bodies: unknown[] = [];
  const policy = new JevPolicy({
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return {
        status: 200,
        json: async () => ({
          model: "jev-test",
          answers: { item: answer(["a", "NONE"], "a", 0.8) },
        }),
      };
    },
  });
  const picked = await policy.pickItem(PAGE, plan());
  expect(picked).toEqual({ id: "a", confidence: 0.8 });
  const body = bodies[0] as {
    questions: { item: { criteria: Map<string, string> | Record<string, string> } };
    state: { plan: { checklist: string[] } };
  };
  expect(body.state.plan.checklist[0]).toContain("[ready]");
  expect(body.questions.item).toBeDefined();
  await policy.close?.();
  vi.unstubAllEnvs();
});
