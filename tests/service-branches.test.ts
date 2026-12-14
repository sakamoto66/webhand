/** Fast unit tests exercising validation, error, and edge-case branches across `src/service/*` and `src/commands/*`. */

import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CHECK_INCONCLUSIVE, CliExit, deps, OK, STALE, UNCERTAIN } from "../src/commands/context.ts";
import { parseKv } from "../src/commands/kv.ts";
import { Decision, MutationUncertain, StalePage } from "../src/core/types.ts";
import * as engines from "../src/engines/index.ts";
import { JevPolicy } from "../src/policies/jev.ts";
import { textBlocks } from "../src/scans/text-blocks.ts";
import { executeAct } from "../src/service/act.ts";
import { executeDo } from "../src/service/do.ts";
import { executeInspect } from "../src/service/inspect.ts";
import { executePlaybook } from "../src/service/playbook.ts";
import { executeRead } from "../src/service/read.ts";
import { compactElements, resolveEngine } from "../src/service/runtime.ts";
import { executeSession } from "../src/service/session.ts";
import { executeVerify } from "../src/service/verify.ts";
import { savePlaybook } from "../src/storage/playbook.ts";
import * as session from "../src/storage/session.ts";
import { cli, cliExit, tmpPath } from "./helpers.ts";

function seedFakeSession(id = "default", overrides: Record<string, unknown> = {}) {
  const dir = tmpPath();
  session.use(id);
  const state: session.State = {
    id,
    engine: "chrome",
    start_url: "https://demo.test/",
    page: {
      url: "https://demo.test/",
      title: "Demo",
      text: "Hello World",
      w: 1280,
      h: 720,
      actions: [
        { id: "e1", kind: "click", node: 1, role: "button", label: "Save", value: "", change: "control" },
        { id: "e2", kind: "fill", node: 2, role: "textbox", label: "Name", value: "" },
        { id: "e3", kind: "upload", node: 3, role: "button", label: "File", value: "" },
        { id: "wait", kind: "wait", label: "Wait" },
      ],
    },
    plan: { goal: "Demo goal", steps: [{ instruction: "Step 1" }], values: [], notes: [], attempt: 1 },
    history: [],
    decisions: 0,
    max_attempts: 2,
    max_actions: 30,
    max_decisions: 60,
    log: join(dir, "run.jsonl"),
    ...overrides,
  };
  session.save(state);
  return state;
}

function mockAttach(driver: Record<string, unknown>) {
  const realChrome = engines.engineFor("chrome");
  vi.spyOn(engines, "engineFor").mockReturnValue({
    ...realChrome,
    attach: async () => ({ close: async () => {}, ...driver }) as never,
  });
}

beforeEach(() => {
  vi.stubEnv("TYPESAFE_API_KEY", "test");
  deps.policy = () =>
    ({
      name: "stub",
      calls: [],
      config: () => ({ chooser: "stub" }),
      choose: async () => new Decision("DONE"),
    }) as never;
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("parseKv validates KEY=VALUE syntax", () => {
  expect(parseKv(undefined, "value")).toBeUndefined();
  expect(parseKv(["a=1", "b=2=3"], "value")).toEqual({ a: "1", b: "2=3" });
  expect(() => parseKv(["noequals"], "value")).toThrow(CliExit);
  expect(() => parseKv(["=empty"], "value")).toThrow(CliExit);
});

test("executeDo validates conflicting flags, draft playbooks, and attempt limits", async () => {
  await expect(executeDo({ url: "https://a.test", goal: "g", auth: "a", profile: "p" })).rejects.toThrow("both");
  await expect(
    executeDo({ url: "https://a.test", goal: "g", mode: "explore", profile: "p", allow_domains: ["a.test"] }),
  ).rejects.toThrow("refuses saved profiles");
  await expect(executeDo({ url: "https://a.test", goal: "g", mode: "explore" })).rejects.toThrow("allow_domains");
  await expect(executeDo({ goal: "g" })).rejects.toThrow("`url` is required");
  await expect(executeDo({ url: "https://a.test" })).rejects.toThrow("`goal` is required");
  await expect(executeDo({ playbook: "missing/pb" })).rejects.toThrow("Playbook not found");

  savePlaybook(
    {
      id: "draft/only",
      title: "Draft",
      status: "draft",
      domains: ["a.test"],
      start_url: "https://a.test/",
      mode: "normal",
      facts: [],
      params: {},
      steps: [],
      checks: [],
    },
    "user",
  );
  await expect(executeDo({ playbook: "draft/only" })).rejects.toThrow("still draft");

  // Exceeding attempt limit on restart
  seedFakeSession("limit", { max_attempts: 1, plan: { goal: "g", steps: [], values: [], notes: [], attempt: 1 } });
  await expect(executeDo({ session: "limit", restart: true })).rejects.toThrow("Attempt limit");

  // Outcome mapping branches (needs_value, needs_human, escalate, stuck, blocked, uncertain, budget, jev_failed)
  for (const [op, expectedStatus] of [
    ["NEEDS_HUMAN", "needs_human"],
    ["ESCALATE", "escalate"],
    ["BLOCKED", "blocked"],
  ] as const) {
    seedFakeSession("out");
    mockAttach({
      observe: async () => session.load()?.page,
      fresh: async () => true,
    });
    deps.policy = () =>
      ({
        name: "stub",
        calls: [],
        config: () => ({ chooser: "stub" }),
        choose: async () => new Decision(op),
      }) as never;
    const res = await executeDo({ session: "out", human_done: true });
    expect(res.status).toBe(expectedStatus);
  }
});

test("executeAct handles StalePage, MutationUncertain, read-only refusal, and validation errors", async () => {
  seedFakeSession("act");
  mockAttach({
    observe: async () => session.load()?.page,
    fresh: async () => true,
    act: async () => {
      throw new StalePage("Changed", ["url"]);
    },
  });
  const stale = await executeAct({ session: "act", action: "click", target: "1" });
  expect(stale.ok).toBe(false);
  expect(stale.stale).toBe(true);
  expect(stale.exit_code).toBe(STALE);

  mockAttach({
    observe: async () => session.load()?.page,
    fresh: async () => true,
    act: async () => {
      throw new MutationUncertain("Interrupted");
    },
  });
  const unc = await executeAct({ session: "act", action: "click", target: "1" });
  expect(unc.ok).toBe(false);
  expect(unc.uncertain).toBe(true);
  expect(unc.exit_code).toBe(UNCERTAIN);

  // Validation errors & read-only refusal
  seedFakeSession("act-ro", { read_only: { allow: [] } });
  mockAttach({ observe: async () => session.load()?.page, fresh: async () => true });
  await expect(executeAct({ session: "act-ro", action: "click", target: "1" })).rejects.toThrow("read-only");
  await expect(executeAct({ session: "act-ro", action: "navigate" })).rejects.toThrow("`url` is required");
  await expect(executeAct({ session: "act-ro", action: "tab" })).rejects.toThrow("`tab`");
  await expect(executeAct({ session: "act-ro", action: "click" })).rejects.toThrow("`target`");
  await expect(executeAct({ session: "act-ro", action: "click", target: "99" })).rejects.toThrow("not valid");
  await expect(executeAct({ session: "act-ro", action: "upload", target: "3" })).rejects.toThrow("`file`");
  await expect(executeAct({ session: "act-ro", action: "click", visual_target: "Missing icon" })).rejects.toThrow(
    "does not support JPEG",
  );
});

test("executeRead, executeVerify, executeInspect, executePlaybook, and executeSession error/fallback branches", async () => {
  seedFakeSession("misc");
  mockAttach({
    observe: async () => session.load()?.page,
    fresh: async () => true,
  });

  // Read visual errors
  await expect(executeRead({ session: "misc", mode: "visual" })).rejects.toThrow("`question` is required");
  await expect(executeRead({ session: "misc", mode: "visual", question: "Red?" })).rejects.toThrow("JPEG");

  // Verify errors & inconclusive visual check without JPEG engine
  await expect(executeVerify({ session: "misc" })).rejects.toThrow("No checks provided");
  await expect(executeVerify({ session: "misc", playbook: "nope" })).rejects.toThrow("Playbook not found");
  await expect(executeVerify({ session: "misc", checks: ["visual:"] })).rejects.toThrow("Empty visual check");
  const inc = await executeVerify({ session: "misc", checks: ["visual:Something"] });
  expect(inc.overall).toBe("NOT CONFIRMED");
  expect(inc.exit_code).toBe(CHECK_INCONCLUSIVE);

  // Inspect non-Browser driver fallback branches (tabs, console, network, downloads)
  const tabs = await executeInspect({ session: "misc", what: "tabs" });
  expect(tabs.tabs).toHaveLength(1);
  const cons = await executeInspect({ session: "misc", what: "console" });
  expect(cons.note).toContain("only available on local");
  const net = await executeInspect({ session: "misc", what: "network" });
  expect(net.note).toContain("only available on local");
  const dl = await executeInspect({ session: "misc", what: "downloads" });
  expect(dl.downloads).toEqual([]);

  // Playbook validation errors
  await expect(executePlaybook({ action: "get" })).rejects.toThrow("`id` is required");
  await expect(executePlaybook({ action: "save" })).rejects.toThrow("`id` is required");
  await expect(executePlaybook({ action: "approve" })).rejects.toThrow("`id` is required");
  await expect(executePlaybook({ action: "record" })).rejects.toThrow("`id` and `url`");

  // Session validation errors
  await expect(executeSession({ action: "profile_delete" })).rejects.toThrow("`name` is required");
  await expect(executeSession({ action: "profile_delete", name: "missing_prof" })).rejects.toThrow("Profile not found");
  await expect(executeSession({ action: "profile_login" })).rejects.toThrow("`name` is required");
  await expect(executeSession({ action: "auth_delete" })).rejects.toThrow("`name` is required");
  await expect(executeSession({ action: "auth_delete", name: "missing_auth" })).rejects.toThrow(
    "Saved login not found",
  );
  await expect(executeSession({ action: "auth_save" })).rejects.toThrow("`name` is required");

  // CLI help & playbook run empty rows
  const helpRes = await cli("--help");
  expect(helpRes.code).toBe(OK);
  expect(helpRes.out).toContain("mcp");
  expect(await cliExit("playbook", "run")).toContain("Playbook id is required");

  // textBlocks & JevPolicy.scoreNoul & CLI option-parsing branches
  expect(textBlocks({ text: "Heading\n\nParagraph 1\n\nParagraph 2" }).length).toBeGreaterThanOrEqual(1);
  expect(textBlocks({ text: "" })).toEqual([]);
  const noulPolicy = new JevPolicy({
    fetch: async () => ({ status: 200, json: async () => ({ model: "jev-latest", answers: { a: { noul: 0.75 } } }) }),
  });
  expect((await noulPolicy.scoreNoul({ x: 1 }, [{ key: "a", instructions: "ok?" }])).get("a")).toBe(0.75);
  expect((await noulPolicy.scoreNoul({ x: 1 }, [])).size).toBe(0);

  // Exercise CLI flag conversion branches on `do` and `read`
  seedFakeSession("flags");
  mockAttach({ observe: async () => session.load()?.page, fresh: async () => true });
  const doFlags = await cli(
    "do",
    "--id",
    "flags",
    "--goal",
    "Updated goal",
    "--step",
    "Step A",
    "--step",
    "[person] Sign in",
    "--value",
    "City=Kyoto",
    "--expect",
    "Confirmed",
    "--focus",
    "main",
    "--skip",
    "footer",
    "--read",
    "text",
    "--recover",
  );
  expect(doFlags.code).toBe(OK);

  const readFlags = await cli("read", "elements", "--id", "flags", "--all", "--read", "text");
  expect(readFlags.code).toBe(OK);
});

test("resolveEngine resolves auto, compactElements surfaces scroll areas, act scroll uses area fallback, and close unwraps Verdict", async () => {
  // resolveEngine never returns unresolved "auto"
  const eng = resolveEngine({});
  expect(eng).not.toBe("auto");
  expect(() => engines.engineFor(eng)).not.toThrow();
  expect(resolveEngine({ headed: true })).toBe("chrome");

  // Scroll area surfacing + fallback when page cannot scroll directly
  const pageWithArea = {
    url: "https://demo.test/terms",
    title: "Terms",
    text: "Terms of sale",
    w: 1280,
    h: 720,
    actions: [
      { id: "e1", kind: "click", node: 1, role: "button", label: "Print", value: "" },
      { id: "scroll_area_2_down", kind: "scroll_element", label: "Scroll area 2 down" },
    ],
  };
  expect(compactElements(pageWithArea).items.some((i) => i.includes("SCROLL_AREA_2_DOWN"))).toBe(true);

  const ranOps: string[] = [];
  seedFakeSession("area", { page: pageWithArea });
  mockAttach({
    observe: async () => pageWithArea,
    fresh: async () => true,
    act: async (action: { id?: string }) => {
      ranOps.push(String(action.id ?? ""));
      return { page_changed: true };
    },
  });
  const scrollRes = await executeAct({ session: "area", action: "scroll", direction: "down" });
  expect(scrollRes.ok).toBe(true);
  expect(scrollRes.action_summary).toBe("SCROLL_AREA_2_DOWN");
  expect(ranOps).toEqual(["scroll_area_2_down"]);

  // session close unwraps { success, evidence } into boolean verified in run_end
  const state = seedFakeSession("verdict");
  mockAttach({ observe: async () => state.page });
  const closed = await executeSession(
    { action: "close", session: "verdict", status: "done", reason: "ok" },
    { verify: async () => ({ success: true, evidence: { placed: "yes" } }) as never },
  );
  expect(closed.verified).toBe(true);
  const { readFileSync } = await import("node:fs");
  const lines = readFileSync(state.log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const end = lines.find((l) => l.type === "run_end");
  expect(end?.verified).toBe(true);
  expect(end?.evidence).toEqual({ placed: "yes" });
});
