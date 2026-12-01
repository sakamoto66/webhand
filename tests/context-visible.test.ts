import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { type Actor, Budget, runAgent } from "../src/agent/index.ts";
import { OK } from "../src/commands/context.ts";
import { Recorder } from "../src/core/metrics.ts";
import { type Action, Decision, type Page, type Plan, type Policy } from "../src/core/types.ts";
import * as engines from "../src/engines/index.ts";
import { type Fetch, JevPolicy } from "../src/policies/jev.ts";
import * as session from "../src/storage/session.ts";
import { cli, readEvents, tmpPath } from "./helpers.ts";

afterEach(() => {
  session.use();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function makeClickActions(nodes: number[], prefix = "Item", extra: Partial<Action> = {}): Action[] {
  return nodes.map((node, idx) => ({
    id: `e${node}`,
    kind: "click",
    node,
    role: "button",
    label: `${prefix} ${idx + 1}`,
    ...extra,
  }));
}

// biome-ignore lint/suspicious/noExplicitAny: build mock Jev response matching request criteria keys.
function choiceResponse(req: any, operation: string, targetKey: string | null = null): any {
  const opKeys = Object.keys(req.questions.operation.criteria);
  // biome-ignore lint/suspicious/noExplicitAny: dynamic answer map.
  const answers: Record<string, any> = {
    operation: {
      choice: operation,
      confidence: 0.9,
      probabilities: Object.fromEntries(opKeys.map((k) => [k, k === operation ? 1 : 0])),
    },
  };
  const targetQuestion = `${operation.toLowerCase()}_target`;
  if (req.questions[targetQuestion] && targetKey !== null) {
    const tKeys = Object.keys(req.questions[targetQuestion].criteria);
    answers[targetQuestion] = {
      choice: targetKey,
      confidence: 0.9,
      probabilities: Object.fromEntries(tKeys.map((k) => [k, k === targetKey ? 1 : 0])),
    };
  }
  return { model: "jev-test", usage: { input_tokens: 100, output_tokens: 10 }, answers };
}

test("viewport-first asks about the viewport first, and about the whole page on miss, missed_before, few_hidden, or replan_same_url", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "test");
  const actions = (hidden: number): Action[] => [
    ...makeClickActions([1, 2], "Near"),
    ...makeClickActions(
      Array.from({ length: hidden }, (_, i) => i + 10),
      "Far",
      { offscreen: true, at: "below 900px" },
    ),
    { id: "scroll_down", kind: "scroll", label: "Scroll down" },
    { id: "wait", kind: "wait", label: "Wait" },
  ];
  const run = async (hidden: number, answers: [string, string | null][], planExtra: Partial<Plan> = {}) => {
    // biome-ignore lint/suspicious/noExplicitAny: inspect mock request bodies.
    const bodies: any[] = [];
    const fetch: Fetch = async (_url, init) => {
      const req = JSON.parse(init.body);
      bodies.push(req);
      const [operation, target] = answers[bodies.length - 1] as [string, string | null];
      return { status: 200, json: async () => choiceResponse(req, operation, target) };
    };
    const policy = new JevPolicy({ fetch });
    const page: Page = { url: "http://local/v", title: "V", text: "V", actions: actions(hidden) };
    const plan: Plan = { goal: "g", steps: [], values: [], ...planExtra };
    const decision = await policy.choose(page, plan, []);
    return { bodies, decision, fields: policy.events.at(-1)?.fields, policy, page, plan };
  };

  const near = await run(20, [["CLICK", "1"]]);
  expect(near.bodies).toHaveLength(1);
  expect(Object.keys(near.bodies[0].questions.click_target.criteria)).toEqual(["1", "2", "NOT_VISIBLE"]);
  expect(near.bodies[0].state.page.hidden_elements).toBe(20);
  expect(near.bodies[0].questions.operation.criteria).not.toHaveProperty("SCROLL_DOWN");
  expect(near.bodies[0].questions.operation.criteria).not.toHaveProperty("WAIT");
  expect(near.bodies[0].questions.operation.instructions.rules).toContain("they are not listed now");
  expect(near.bodies[0].questions.operation.instructions.rules).toContain("page.status.kind");
  expect(near.fields).toMatchObject({ hidden_elements: 20, skipped: false, fallback: false });

  for (const [operation, target] of [
    ["CLICK", "NOT_VISIBLE"],
    ["BLOCKED", null],
    ["ESCALATE", null],
  ] as [string, string | null][]) {
    const far = await run(20, [
      [operation, target],
      ["CLICK", "3"],
    ]);
    expect(far.bodies).toHaveLength(2);
    expect(Object.keys(far.bodies[1].questions.click_target.criteria)).toHaveLength(22 + 1);
    expect(far.bodies[1].state.page).not.toHaveProperty("hidden_elements");
    expect(far.bodies[1].questions.operation.criteria).toHaveProperty("SCROLL_DOWN");
    expect(far.bodies[1].questions.operation.criteria).toHaveProperty("WAIT");
    expect(far.decision.action?.label).toBe("Far 1");
    expect(far.fields).toMatchObject({
      fallback: true,
      fallback_reason: (target ?? operation).toLowerCase(),
    });
  }

  // After a miss, the same address is asked about whole at once; another address starts from the viewport again.
  const missed = await run(20, [
    ["CLICK", "NOT_VISIBLE"],
    ["CLICK", "3"],
    ["CLICK", "3"],
    ["CLICK", "1"],
  ]);
  await missed.policy.choose(missed.page, missed.plan, []);
  expect(missed.bodies).toHaveLength(3);
  expect(missed.bodies[2].state.page).not.toHaveProperty("hidden_elements");
  expect(missed.policy.events.at(-1)?.fields).toMatchObject({ skipped: true, skip_reason: "missed_before" });
  await missed.policy.choose({ ...missed.page, url: "http://local/other" }, missed.plan, []);
  expect(missed.bodies).toHaveLength(4);
  expect(missed.bodies[3].state.page.hidden_elements).toBe(20);

  // Fewer than 20 hidden elements asks the whole page at once.
  const few = await run(19, [["CLICK", "3"]]);
  expect(few.bodies).toHaveLength(1);
  expect(Object.keys(few.bodies[0].questions.click_target.criteria)).toHaveLength(21 + 1);
  expect(few.fields).toMatchObject({ hidden_elements: 19, skipped: true, skip_reason: "few_hidden" });

  // A URL recorded in plan.whole_urls (e.g. after same-URL replan) skips viewport-first, while other URLs do not.
  const replanned = await run(
    20,
    [
      ["CLICK", "3"],
      ["CLICK", "1"],
    ],
    { whole_urls: ["http://local/v"] },
  );
  expect(replanned.bodies).toHaveLength(1);
  expect(replanned.bodies[0].state.page).not.toHaveProperty("hidden_elements");
  expect(replanned.fields).toMatchObject({ hidden_elements: 20, skipped: true, skip_reason: "replan_same_url" });
  expect(replanned.bodies[0].state.plan).not.toHaveProperty("whole_urls");
  await replanned.policy.choose({ ...replanned.page, url: "http://local/other" }, replanned.plan, []);
  expect(replanned.bodies).toHaveLength(2);
  expect(replanned.bodies[1].state.page.hidden_elements).toBe(20);
});

test("runAgent flushes policy.events (context_visible) into the recorder log", async () => {
  const dir = tmpPath();
  const logPath = join(dir, "run.jsonl");
  const recorder = new Recorder(logPath);
  const click: Action = { id: "e1", kind: "click", node: 1, role: "button", label: "Submit" };
  const page: Page = { url: "http://local/page", title: "Page", text: "Page", actions: [click] };
  let acted = false;
  const browser: Actor = {
    observe: async () => (acted ? { ...page, text: "Done" } : page),
    fresh: async () => true,
    act: async () => {
      acted = true;
    },
  };
  let step = 0;
  const policy: Policy = {
    name: "fake",
    calls: [],
    events: [],
    config: () => ({}),
    async choose() {
      step += 1;
      policy.events?.push({
        type: "context_visible",
        fields: { hidden_elements: step === 1 ? 25 : 0, skipped: step !== 1, fallback: false },
      });
      return step === 1
        ? new Decision("CLICK", click, { confidence: 0.9 })
        : new Decision("DONE", null, { confidence: 0.95 });
    },
  };

  const result = await runAgent(browser, policy, { goal: "g", steps: [], values: [] }, recorder, new Budget());
  recorder.close();

  expect(result.outcome).toBe("GOAL_REPORTED");
  const events = readEvents(logPath).filter((e) => e.type === "context_visible");
  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({
    type: "context_visible",
    attempt: 1,
    hidden_elements: 25,
    skipped: false,
    fallback: false,
  });
  expect(events[1]).toMatchObject({
    type: "context_visible",
    attempt: 1,
    hidden_elements: 0,
    skipped: true,
    fallback: false,
  });
});

test("replan on the same URL records state.page.url in plan.whole_urls, while --restart and --url do not", async () => {
  const home = tmpPath();
  vi.stubEnv("WEBHAND_HOME", home);

  const seedSession = (id: string, pageUrl: string): string => {
    const logPath = join(home, `${id}.jsonl`);
    const state: session.State = {
      id,
      engine: "chrome",
      start_url: "http://local/start",
      page: { url: pageUrl, title: "Current", text: "Current", actions: [] },
      plan: { goal: "g", steps: [{ actor: "jev", instruction: "Do it" }], values: [], notes: [], attempt: 1 },
      service: null,
      history: [],
      decisions: 1,
      attempt_decisions: 1,
      attempt_unused: false,
      outcome: "STUCK",
      outcomes: [],
      max_attempts: 5,
      max_actions: 30,
      max_decisions: 60,
      started: 0,
      log: logPath,
    };
    session.use(id);
    session.save(state);
    return id;
  };

  // 1. Same-URL replan (no --url, no --restart) adds state.page.url to plan.whole_urls.
  const sameId = seedSession("same", "http://local/items");
  const sameRes = await cli("replan", "--id", sameId, "--reason", "chose wrong item in view");
  expect(sameRes.code).toBe(OK);
  session.use(sameId);
  expect(session.load()?.plan.whole_urls).toEqual(["http://local/items"]);

  // Replanning again on the same URL deduplicates plan.whole_urls.
  const s = session.load() as session.State;
  s.attempt_unused = false;
  s.outcome = "STUCK";
  session.save(s);
  expect((await cli("replan", "--id", sameId, "--reason", "second retry")).code).toBe(OK);
  session.use(sameId);
  expect(session.load()?.plan.whole_urls).toEqual(["http://local/items"]);

  // 2. replan --restart and replan --url navigate away, so they do not add state.page.url to plan.whole_urls.
  const realChrome = engines.engineFor("chrome");
  vi.spyOn(engines, "engineFor").mockReturnValue({
    ...realChrome,
    attach: async (_state, url) =>
      ({
        observe: async () => ({ url: url ?? "http://local/start", title: "Nav", text: "Nav", actions: [] }),
        close: async () => {},
      }) as never,
  });

  const restartId = seedSession("restart", "http://local/items");
  const restartRes = await cli("replan", "--id", restartId, "--reason", "start over", "--restart");
  expect(restartRes.code).toBe(OK);
  session.use(restartId);
  expect(session.load()?.plan.whole_urls).toBeUndefined();

  const urlId = seedSession("navurl", "http://local/items");
  const urlRes = await cli("replan", "--id", urlId, "--reason", "other route", "--url", "http://local/other");
  expect(urlRes.code).toBe(OK);
  session.use(urlId);
  expect(session.load()?.plan.whole_urls).toBeUndefined();
});
