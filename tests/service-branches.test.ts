/** Fast unit tests exercising validation, error, and edge-case branches across `src/service/*` and `src/commands/*`. */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Browser } from "../src/browser/index.ts";
import { CHECK_INCONCLUSIVE, CliExit, deps, OK, STALE, UNCERTAIN } from "../src/commands/context.ts";
import { parseKv } from "../src/commands/kv.ts";
import { Decision, MutationUncertain, StalePage } from "../src/core/types.ts";
import * as engines from "../src/engines/index.ts";
import { JevPolicy } from "../src/policies/jev.ts";
import { textBlocks } from "../src/scans/text-blocks.ts";
import { executeAct } from "../src/service/act.ts";
import { executeDo } from "../src/service/do.ts";
import { closeAllPersistentSessions, enablePersistentMode, stopAllActiveRecordings } from "../src/service/index.ts";
import { executeInspect } from "../src/service/inspect.ts";
import { executePlaybook } from "../src/service/playbook.ts";
import { executeRead } from "../src/service/read.ts";
import { attachDriver, compactElements, markAllPagesClosed, resolveEngine } from "../src/service/runtime.ts";
import { closeOpenSessionsForShutdown, executeSession } from "../src/service/session.ts";
import { executeVerify } from "../src/service/verify.ts";
import { SiteMemory } from "../src/storage/memory.ts";
import { savePlaybook, saveSite } from "../src/storage/playbook.ts";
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

afterEach(async () => {
  enablePersistentMode(false);
  await closeAllPersistentSessions();
  await stopAllActiveRecordings();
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

  // hideVerified omits verified from SessionResult while still recording run_end.verified in the log
  const hidden = seedFakeSession("verdict-hidden");
  mockAttach({ observe: async () => hidden.page });
  const hiddenClose = await executeSession(
    { action: "close", session: "verdict-hidden", status: "done", reason: "ok" },
    { hideVerified: true, verify: async () => ({ success: false, evidence: { placed: "no" } }) as never },
  );
  expect("verified" in hiddenClose).toBe(false);
  const hiddenLines = readFileSync(hidden.log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const hiddenEnd = hiddenLines.find((l) => l.type === "run_end");
  expect(hiddenEnd?.verified).toBe(false);
  expect(hiddenEnd?.evidence).toEqual({ placed: "no" });
});

test("MCP-exit fallback closes open sessions via resolver, checks SiteMemory confirmation rules, and deduplicates concurrent close", async () => {
  const readEnd = (log: string) =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));

  // 1. verified=true confirms SiteMemory on shutdown fallback.
  const mem = new SiteMemory();
  mem.record({ from: "https://demo.test/", to: "https://demo.test/done", kind: "click", label: "Save", changed: true });
  const state = seedFakeSession("shutdown-fallback", {
    history: [{ step: 1, attempt: 1, kind: "click", action: "Save", url: "https://demo.test/", page_changed: true }],
  });
  mockAttach({ observe: async () => state.page });
  enablePersistentMode(true);
  const { release } = await attachDriver(state, null, state.view);
  await release();

  let afterRuns = 0;
  await closeOpenSessionsForShutdown(async (sid) => {
    expect(sid).toBe("shutdown-fallback");
    return {
      hooks: { verify: async () => ({ success: true, evidence: { placed: "yes" } }) as never },
      after: () => {
        afterRuns++;
      },
    };
  });

  session.use("shutdown-fallback");
  expect(session.load()).toBe(null);
  const end = readEnd(state.log).find((l) => l.type === "run_end");
  expect(end?.status).toBe("shutdown");
  expect(end?.reason).toBe("MCP exited without session close");
  expect(end?.verified).toBe(true);
  expect(end?.evidence).toEqual({ placed: "yes" });
  expect(afterRuns).toBe(1);
  expect(new SiteMemory().hosts().find((h) => h.host === "demo.test")?.worked).toBe(1);

  // 2. verified=false does NOT confirm SiteMemory on shutdown fallback.
  const mem2 = new SiteMemory();
  mem2.record({
    from: "https://other.test/",
    to: "https://other.test/done",
    kind: "click",
    label: "Go",
    changed: true,
  });
  const failState = seedFakeSession("shutdown-unverified", {
    history: [{ step: 1, attempt: 1, kind: "click", action: "Go", url: "https://other.test/", page_changed: true }],
  });
  mockAttach({ observe: async () => failState.page });
  const { release: releaseFail } = await attachDriver(failState, null, failState.view);
  await releaseFail();
  await closeOpenSessionsForShutdown(async () => ({
    hooks: { verify: async () => ({ success: false, evidence: { placed: "no" } }) as never },
  }));
  expect(new SiteMemory().hosts().find((h) => h.host === "other.test")?.worked).toBe(0);

  // 3. Concurrent explicit close + shutdown fallback deduplicate to one run_end and one verify call.
  const dupState = seedFakeSession("concurrent-close");
  mockAttach({ observe: async () => dupState.page });
  const { release: releaseDup } = await attachDriver(dupState, null, dupState.view);
  await releaseDup();
  let verifyCalls = 0;
  let fallbackAfterCalls = 0;
  let releaseVerify!: () => void;
  const verifyGate = new Promise<void>((resolve) => {
    releaseVerify = resolve;
  });
  const explicitPromise = executeSession(
    { action: "close", session: "concurrent-close", status: "done" },
    {
      verify: async () => {
        verifyCalls++;
        await verifyGate;
        return { success: true, evidence: "ok" } as never;
      },
    },
  );
  const shutdownPromise = closeOpenSessionsForShutdown(async () => ({
    hooks: {
      verify: async () => {
        verifyCalls++;
        return { success: true, evidence: "dup" } as never;
      },
    },
    after: () => {
      fallbackAfterCalls++;
    },
  }));
  releaseVerify();
  const [explicitResult] = await Promise.all([explicitPromise, shutdownPromise]);
  expect(explicitResult.status).toBe("done");
  expect(verifyCalls).toBe(1);
  expect(fallbackAfterCalls).toBe(0);
  expect(readEnd(dupState.log).filter((l) => l.type === "run_end")).toHaveLength(1);

  // 4. External callers cannot inject internal shutdown / closed_by_page statuses.
  seedFakeSession("reject-internal-status");
  await expect(
    executeSession({ action: "close", session: "reject-internal-status", status: "closed_by_page" as never }),
  ).rejects.toThrow("Invalid close status");
  await expect(
    executeSession({ action: "close", session: "reject-internal-status", status: "shutdown" as never }),
  ).rejects.toThrow("Invalid close status");
});

test("a session whose tabs all closed is recorded with snake_case evidence and skips verify on both host close and shutdown; executeDo persists progress on StalePage; closeAllPersistentSessions clears registry", async () => {
  const readEnds = (log: string) =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((l) => l.type === "run_end");

  // Host-initiated close keeps the host's status, skips verify, and writes snake_case self-close evidence.
  const hostState = seedFakeSession("page-closed-host", {
    history: [{ step: 1, attempt: 1, kind: "click", action: "Close", url: "https://demo.test/", page_changed: true }],
  });
  mockAttach({ observe: async () => hostState.page });
  markAllPagesClosed("page-closed-host", "https://demo.test/popup?token=secret");
  let hostVerifyCalls = 0;
  const closed = await executeSession(
    { action: "close", session: "page-closed-host", status: "done", reason: "ok" },
    {
      verify: async () => {
        hostVerifyCalls++;
        return { success: true, evidence: { placed: "yes" } } as never;
      },
    },
  );
  expect(closed.status).toBe("done");
  expect(hostVerifyCalls).toBe(0);
  const hostEnd = readEnds(hostState.log)[0];
  expect(hostEnd?.status).toBe("done");
  expect(hostEnd?.verified).toBe(null);
  expect(hostEnd?.evidence).toEqual({
    page_closed: true,
    page_closed_url: "https://demo.test/popup?token=%3Credacted%3E",
    snapshot_url: "https://demo.test/",
    snapshot_title: "Demo",
    snapshot_step: 1,
  });

  // executeDo throwing StalePage("Every tab is closed") after an action still saves state before rethrowing,
  // so subsequent closeOpenSessionsForShutdown records accurate actions & snapshot_step.
  const doState = seedFakeSession("do-self-closed");
  let stepCount = 0;
  mockAttach({
    fresh: async () => true,
    act: async () => {
      stepCount++;
    },
    observe: async () => {
      if (stepCount > 0) {
        markAllPagesClosed("do-self-closed", "https://demo.test/");
        throw new StalePage("Every tab is closed");
      }
      return doState.page;
    },
  });
  deps.policy = () =>
    ({
      name: "stub",
      calls: [],
      config: () => ({ chooser: "stub" }),
      choose: async () => new Decision("CLICK", doState.page.actions[0]),
    }) as never;
  enablePersistentMode(true);
  await expect(executeDo({ session: "do-self-closed", goal: "Click Save" })).rejects.toThrow("Every tab is closed");
  let shutVerifyCalls = 0;
  await closeOpenSessionsForShutdown(async () => ({
    hooks: {
      verify: async () => {
        shutVerifyCalls++;
        return { success: true, evidence: { placed: "yes" } } as never;
      },
    },
  }));
  expect(shutVerifyCalls).toBe(0);
  const shutEnd = readEnds(doState.log)[0];
  expect(shutEnd?.status).toBe("closed_by_page");
  expect(shutEnd?.reason).toBe("Page closed itself");
  expect(shutEnd?.verified).toBe(null);
  expect(shutEnd?.actions).toBe(1);
  expect(shutEnd?.evidence).toEqual({
    page_closed: true,
    page_closed_url: "https://demo.test/",
    snapshot_url: "https://demo.test/",
    snapshot_title: "Demo",
    snapshot_step: 1,
  });

  // closeAllPersistentSessions clears allPagesClosedInfo so a later session with the same id starts clean.
  const leaked = seedFakeSession("reuse-id");
  mockAttach({ observe: async () => leaked.page });
  const { release } = await attachDriver(leaked, null, leaked.view);
  await release();
  markAllPagesClosed("reuse-id", "https://demo.test/old");
  await closeAllPersistentSessions();

  const reused = seedFakeSession("reuse-id");
  mockAttach({ observe: async () => reused.page });
  const closedReused = await executeSession(
    { action: "close", session: "reuse-id", status: "done" },
    { verify: async () => ({ success: true, evidence: { fresh: true } }) as never },
  );
  expect(closedReused.verified).toBe(true);
  expect(readEnds(reused.log)[0]?.evidence).toEqual({ fresh: true });
});

test("executePlaybook handles site CRUD, from_log, migrate, and recording lifecycle (record_start/stop & record)", async () => {
  const cwd = tmpPath();
  mkdirSync(cwd, { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(cwd);

  // Save & approve site profile via CLI + service
  const cliSite = await cli(
    "playbook",
    "save",
    "portal",
    "--kind",
    "site",
    "--url",
    "https://portal.test/",
    "--description",
    "Internal portal",
    "--page",
    "https://portal.test/home=Home page",
    "--login-required",
    "--login-url",
    "https://portal.test/login",
    "--fact",
    "SSO redirects once",
  );
  expect(cliSite.code).toBe(OK);
  const siteJson = JSON.parse(cliSite.out);
  expect(siteJson.site.site).toBe("portal");
  expect(siteJson.site.status).toBe("draft");
  expect(siteJson.site.login).toEqual({ required: true, url: "https://portal.test/login" });

  const gotSite = await executePlaybook({ action: "get", id: "portal" });
  expect(gotSite.site?.site).toBe("portal");
  const approvedSite = await executePlaybook({ action: "approve", id: "portal" });
  expect(approvedSite.site?.status).toBe("approved");

  // Local relative site URLs note
  saveSite(
    {
      site: "localdoc",
      title: "Local Doc",
      description: "Local",
      status: "draft",
      base_url: "page.html",
      domains: [],
      pages: [{ url: "sub.html", purpose: "Sub" }],
      facts: [],
    },
    "project",
    cwd,
  );
  const localGot = await executePlaybook({ action: "get", id: "localdoc", kind: "site" });
  expect(localGot.note).toContain("file://");
  await expect(executePlaybook({ action: "get", id: "missing", kind: "site" })).rejects.toThrow(
    "Site profile not found",
  );

  // Save from_log + conflict guard
  const logFile = join(cwd, "sample-run.jsonl");
  writeFileSync(
    logFile,
    [
      JSON.stringify({ type: "run_start", goal: "Search portal", url: "https://portal.test/home" }),
      JSON.stringify({
        type: "step",
        step: 1,
        attempt: 1,
        kind: "fill",
        action: "Query",
        url: "https://portal.test/home",
      }),
      JSON.stringify({ type: "step_result", step: 1, page_changed: true }),
      JSON.stringify({ type: "run_end", status: "done", verified: true }),
    ].join("\n"),
  );
  await expect(
    executePlaybook({ action: "save", id: "portal/bad", from_session: true, from_log: logFile }),
  ).rejects.toThrow("Cannot combine");

  const fromLogRes = await executePlaybook({ action: "save", id: "portal/search", from_log: logFile });
  expect(fromLogRes.playbook?.steps).toEqual(['Fill "Query" with {query}']);
  expect(fromLogRes.distill_summary?.source).toBe("run");

  const pbWithSite = await executePlaybook({ action: "get", id: "portal/search" });
  expect(pbWithSite.site?.site).toBe("portal");

  // Migrate (none -> present)
  expect((await executePlaybook({ action: "migrate" })).note).toContain("No legacy");
  const legacyDir = join(cwd, ".webhand", "services", "oldsvc");
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, "service.toml"), 'service = "oldsvc"\nbase_url = "https://old.test/"\n');
  const listedWithLegacy = await executePlaybook({ action: "list" });
  expect(listedWithLegacy.legacy_services).toHaveLength(1);
  const migCli = await cli("playbook", "migrate", "--dry-run");
  expect(migCli.code).toBe(OK);
  expect(JSON.parse(migCli.out).migrated.created).toHaveLength(1);

  // record_start / record_stop error paths
  await expect(
    executePlaybook({ action: "record_start", id: "portal/rec", url: "https://portal.test" }),
  ).rejects.toThrow("persistent MCP mode");
  await expect(executePlaybook({ action: "record_stop", id: "portal/rec" })).rejects.toThrow("No active recording");

  // Persistent record_start -> record_stop & sync record --save with mocked Chrome/Browser
  deps.startChrome = async () => ({ pid: 99999, port: 44444, engine: "chrome", headed: true }) as never;
  vi.spyOn(session, "stopChrome").mockResolvedValue(undefined);
  vi.spyOn(Browser, "open").mockImplementation((async () => {
    let receive: ((src: unknown, ev: unknown) => void) | undefined;
    return {
      version: "Chrome/140",
      browser: { isConnected: () => true },
      context: {
        exposeBinding: async (_name: string, fn: (src: unknown, ev: unknown) => void) => {
          receive = fn;
        },
        addInitScript: async () => {},
        on: () => {},
        pages: () => [
          {
            waitForTimeout: async () => {
              await new Promise((r) => setTimeout(r, 10));
            },
          },
        ],
      },
      page: {
        goto: async () => {
          receive?.(null, { kind: "action", operation: "fill", label: "Search", value: "books", region: "main" });
          receive?.(null, { kind: "action", operation: "click", label: "Go", region: "main" });
        },
      },
      close: async () => {},
    } as never;
  }) as never);

  enablePersistentMode(true);
  const recStart = await executePlaybook({
    action: "record_start",
    id: "portal/recorded",
    url: "https://portal.test/home",
  });
  expect(recStart.action).toBe("record_start");
  expect(recStart.record_log).toBeTruthy();

  await expect(
    executePlaybook({ action: "record_start", id: "portal/recorded", url: "https://portal.test/home" }),
  ).rejects.toThrow("already active");

  const recStop = await executePlaybook({ action: "record_stop" });
  expect(recStop.action).toBe("record_stop");
  expect(recStop.playbook?.id).toBe("portal/recorded");
  expect(recStop.playbook?.steps).toEqual(['Fill "Search" with {search}', 'Click "Go"']);

  // Synchronous record --save with quick deadline
  const syncRec = await executePlaybook({
    action: "record",
    id: "portal/syncrec",
    url: "https://portal.test/home",
    save: true,
    max_minutes: 0.0001,
  });
  expect(syncRec.action).toBe("record");
  expect(syncRec.playbook?.id).toBe("portal/syncrec");
});

test("executeDo enforces explicit allowed_domains only, safely skips unmet-param auto-match, and resolves local relative URLs", async () => {
  const cwd = tmpPath();
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "local.html"), "<h1>Local</h1>");
  vi.spyOn(process, "cwd").mockReturnValue(cwd);

  // Bug #1: inferred `domains` does NOT trigger obscura's allowed_domains refusal; explicit `allowed_domains` DOES
  savePlaybook(
    {
      id: "site/inferred-only",
      title: "Inferred only",
      status: "approved",
      domains: ["demo.test"],
      start_url: "https://demo.test/",
      mode: "normal",
      facts: [],
      params: {},
      steps: [],
      checks: [],
    },
    "project",
    cwd,
  );
  deps.startChrome = async () => {
    throw new CliExit("START_REACHED");
  };
  await expect(executeDo({ playbook: "site/inferred-only", engine: "obscura" })).rejects.toThrow("START_REACHED");

  savePlaybook(
    {
      id: "site/explicit-allow",
      title: "Explicit allow",
      status: "approved",
      domains: ["demo.test"],
      allowed_domains: ["demo.test"],
      start_url: "https://demo.test/",
      mode: "normal",
      facts: [],
      params: {},
      steps: [],
      checks: [],
    },
    "project",
    cwd,
  );
  await expect(executeDo({ playbook: "site/explicit-allow", engine: "obscura" })).rejects.toThrow(
    "does not support allowed_domains enforcement",
  );

  // Bug #2 & #4: approved parameterized playbook with relative start_url & site inheritance
  saveSite(
    {
      site: "local",
      title: "Local Site",
      description: "Fixture site",
      status: "approved",
      base_url: "local.html",
      domains: [],
      pages: [{ url: "local.html", purpose: "Home" }],
      facts: ["Site fact"],
    },
    "project",
    cwd,
  );
  savePlaybook(
    {
      id: "local/flow",
      title: "Search {term}",
      status: "approved",
      domains: [],
      start_url: "local.html",
      mode: "normal",
      facts: ["Flow fact"],
      focus: ["main"],
      params: { term: "Search term" },
      steps: ["Fill {term}"],
      checks: [],
    },
    "project",
    cwd,
  );

  let capturedState: session.State | null = null;
  deps.startChrome = async () => ({ pid: 99998, port: 44445, engine: "chrome" }) as never;
  mockAttach({
    observe: async () => ({ url: "file:///local.html", title: "Local", text: "Local", w: 1280, h: 720, actions: [] }),
    fresh: async () => true,
  });

  // Auto-match without {term}: does NOT crash on missing param, still attaches site + domainFacts
  const autoRes = await executeDo({ url: "local.html", goal: "Search books" });
  expect(autoRes.status).toBe("done");
  expect(autoRes.matched_site).toBe("local");
  expect(autoRes.matched_playbook).toBeUndefined();
  capturedState = session.load();
  expect(capturedState?.plan?.service?.facts).toEqual(["Site fact", "Flow fact"]);
  session.clear();

  // Explicit playbook with missing local file throws PlaybookError
  savePlaybook(
    {
      id: "local/broken",
      title: "Broken",
      status: "approved",
      domains: [],
      start_url: "nonexistent.html",
      mode: "normal",
      facts: [],
      params: {},
      steps: [],
      checks: [],
    },
    "project",
    cwd,
  );
  await expect(executeDo({ playbook: "local/broken" })).rejects.toThrow("Playbook URL file not found");
});
