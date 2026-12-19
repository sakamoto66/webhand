/** Session creation, engine capability validation, and in-place plan updates for `executeDo`. */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Checklist, validateItems } from "../agent/checklist.ts";
import * as agent from "../agent/index.ts";
import { resolveViewport, type ViewChoice } from "../browser/index.ts";
import { parseViewport } from "../browser/viewport.ts";
import { CliExit, deps, type Hooks } from "../commands/context.ts";
import { pageEvent, Recorder, safeUrl } from "../core/metrics.ts";
import type { Item, Plan, Value } from "../core/types.ts";
import { engineFor } from "../engines/index.ts";
import { startHarRecorder, stopHarRecorder } from "../har/session.ts";
import * as authStore from "../storage/auth.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import { fillParams, type Playbook, resolvePlaybookUrl, type SiteProfile } from "../storage/playbook.ts";
import { autoPrune } from "../storage/runs.ts";
import * as session from "../storage/session.ts";
import {
  attachDriver,
  createPolicy,
  defaultLog,
  detachPersistentDriver,
  forgetAllPagesClosed,
  harPathForLog,
  registerPendingOpening,
  resolveEngine,
  validateUploadPath,
} from "./runtime.ts";
import type { DoInput, SessionMode } from "./types.ts";

/**
 * Applies delta edits to a checklist: exempt/remove delete by id, upsert replaces by id in place
 * or appends. Order of untouched items is preserved; validation runs on the merged result.
 */
export function applyItemEdits(items: Item[], edits: NonNullable<DoInput["checklist_edits"]>): Item[] {
  const removed = new Set([...(edits.remove ?? []), ...(edits.exempt ?? [])]);
  const out = items.filter((item) => !removed.has(item.id));
  for (const item of edits.upsert ?? []) {
    const index = out.findIndex((existing) => existing.id === item.id);
    if (index >= 0) out[index] = item;
    else out.push(item);
  }
  return out;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_EXPLORE_MAX_TOTAL = 30;

function valuesFromRecord(record?: Record<string, string>): Value[] {
  if (!record) return [];
  return Object.entries(record).map(([label, value]) => ({ label, value: String(value) }));
}

function mergeValues(existing: Value[], incoming: Value[]): Value[] {
  const map = new Map<string, Value>();
  for (const v of existing) map.set(v.label, v);
  for (const v of incoming) map.set(v.label, v);
  return [...map.values()];
}

/** Converts persisted ordered Playbook steps into checklist items at the storage boundary. */
export function playbookItems(steps: string[]): Item[] {
  let previous: string | undefined;
  return steps.map((raw, index) => {
    const instruction = raw.trim().replace(/^\[person\]\s+/i, "");
    const actor = /^\[person\]\s+/i.test(raw.trim()) ? "human" : "agent";
    const id = `playbook_step_${index + 1}`;
    const item: Item = {
      id,
      what: instruction,
      done_when: instruction,
      ...(previous ? { requires: [previous] } : {}),
      actor,
    };
    previous = id;
    return item;
  });
}

function buildView(input: DoInput): ViewChoice | null {
  const view: ViewChoice = {};
  if (input.focus?.length) view.focus = input.focus;
  if (input.skip?.length) view.skip = input.skip;
  if (input.read?.length && !input.read.includes("none")) view.read = input.read;
  return Object.keys(view).length ? view : null;
}

function resolveSessionSpec(input: DoInput, matchedPb: Playbook | null, domainFacts: string[]) {
  let startUrl = input.url?.trim() || "";
  let goal = input.goal?.trim() || "";
  let items = input.items ?? [];
  let values = valuesFromRecord(input.values);
  const facts = [...domainFacts];
  let mode: SessionMode = input.mode ?? "normal";

  if (matchedPb) {
    const params = input.params ?? {};
    if (!startUrl && matchedPb.start_url) {
      startUrl = resolvePlaybookUrl(fillParams(matchedPb.start_url, params), matchedPb.baseDir, { mustExist: true });
    }
    if (!goal) goal = fillParams(matchedPb.title, params);
    if (!items.length && matchedPb.steps.length) {
      items = playbookItems(matchedPb.steps.map((s) => fillParams(s, params)));
    }
    const paramValues: Value[] = Object.entries(params).map(([k, v]) => ({ label: k, value: v }));
    values = mergeValues(paramValues, values);
    for (const f of matchedPb.facts) {
      if (!facts.includes(f)) facts.push(f);
    }
    if (matchedPb.mode === "read_only" && !input.mode) mode = "read_only";
  }

  if (startUrl && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(startUrl)) {
    startUrl = resolvePlaybookUrl(startUrl, process.cwd(), { mustExist: true });
  }
  if (!startUrl) {
    throw new CliExit("`url` is required when starting a new session (or specify a playbook with `start_url`).");
  }
  if (!goal) throw new CliExit("`goal` is required (or specify a playbook).");
  return { startUrl, goal, items, values, facts, mode };
}

const NO_FILES = "`files` needs a browser on this machine: a remote browser cannot read your files";

function assertEngineCapabilities(input: DoInput, engine: string, effectiveAllowed: string[], wantsHar: boolean): void {
  const engineDef = engineFor(engine);
  if (input.mode === "explore" && !engineDef.capabilities.explore) {
    throw new CliExit('mode "explore" needs a local Linux Chrome (browser chrome or headless-shell)');
  }
  if (wantsHar && !engineDef.capabilities.har) {
    throw new CliExit("`har` needs a browser on this machine, not a remote one");
  }
  if (input.files && Object.keys(input.files).length > 0 && !engineDef.capabilities.files) {
    throw new CliExit(NO_FILES);
  }
  if (input.download_dir && engineDef.windows) {
    throw new CliExit(
      "`download_dir` needs Linux Chrome (browser chrome or headless-shell): the Windows Chrome cannot save to its paths",
    );
  }
  if (input.download_dir && !engineDef.capabilities.downloads) {
    throw new CliExit("`download_dir` needs a browser on this machine, not a remote one");
  }
  if (effectiveAllowed.length > 0 && !engineDef.capabilities.allowedDomains) {
    throw new CliExit(`Browser ${engineDef.label} does not support allowed_domains enforcement.`);
  }
}

export async function openNewSession(
  sid: string,
  input: DoInput,
  hooks: Hooks,
  matchedPb: Playbook | null,
  matchedSite: SiteProfile | null,
  domainFacts: string[],
  allowedDomains: string[],
  playbookViewport?: string,
  signal?: AbortSignal,
): Promise<session.State> {
  if (input.auth && input.profile) throw new CliExit("Cannot use both `auth` and `profile` on the same session.");
  if (input.mode === "explore" && input.profile) {
    throw new CliExit("Explore mode refuses saved profiles; use a throwaway session or test-account `auth`.");
  }
  if (input.mode === "explore" && !input.allow_domains?.length) {
    throw new CliExit("Explore mode requires `allow_domains`.");
  }

  const { startUrl, goal, items, values, facts, mode } = resolveSessionSpec(input, matchedPb, domainFacts);
  if (items.length) {
    const problems = validateItems(items);
    if (problems.length) throw new CliExit(`Checklist items are invalid: ${problems.join("; ")}`);
  }
  const engine = resolveEngine({
    browser: input.browser,
    headed: Boolean(input.headed),
    profile: input.profile ?? null,
  });
  const rawHar = typeof input.har === "string" ? input.har.trim() || undefined : (input.har ?? undefined);
  const requestedHar = rawHar !== undefined ? rawHar : process.env.WIZ_BROWSER_HAR === "1" ? true : undefined;
  const effectiveAllowed = [...new Set([...(input.allow_domains ?? []), ...allowedDomains])];
  assertEngineCapabilities(input, engine, effectiveAllowed, Boolean(requestedHar));

  if (!process.env.TYPESAFE_API_KEY?.trim()) {
    throw new CliExit(
      "TYPESAFE_API_KEY is not set. Export TYPESAFE_API_KEY in your shell profile and restart your coding agent.",
    );
  }
  const precheck = createPolicy();
  await precheck.close?.();

  const rawViewport = playbookViewport ?? matchedPb?.viewport ?? matchedSite?.viewport;
  const viewport = rawViewport ? parseViewport(rawViewport, "playbook.viewport") : resolveViewport();
  forgetAllPagesClosed(sid);

  let chromeState: session.State | null = null;
  let chromeStopPromise: Promise<void> | null = null;
  const stopChromeOnce = () => {
    if (!chromeState) return Promise.resolve();
    const target = chromeState;
    chromeStopPromise ??= session.stopChrome(target).catch(() => {});
    return chromeStopPromise;
  };
  let harState: session.State["har"] = null;
  let harStopPromise: Promise<void> | null = null;
  const stopHarOnce = () => {
    if (!harState) return Promise.resolve();
    const target = harState;
    harStopPromise ??= stopHarRecorder(target).then(
      () => undefined,
      () => undefined,
    );
    return harStopPromise;
  };
  let release: (() => Promise<void>) | undefined;

  const pending = registerPendingOpening(sid, signal, async () => {
    await stopHarOnce();
    await detachPersistentDriver(sid).catch(() => {});
    await stopChromeOnce();
  });
  const throwIfAborted = () => {
    if (!pending.signal.aborted) return;
    throw pending.signal.reason instanceof Error
      ? pending.signal.reason
      : new CliExit("Session startup aborted by MCP shutdown");
  };

  try {
    throwIfAborted();
    chromeState = await deps.startChrome({
      headed: Boolean(input.headed),
      profile: input.profile ?? null,
      engine,
      viewport,
      signal: pending.signal,
    });
    throwIfAborted();
    if (hooks.beforeStart) await hooks.beforeStart(chromeState, sid);
    throwIfAborted();

    const log = hooks.log ?? defaultLog(hooks.task ?? matchedPb?.id.replace(/\//g, "-") ?? matchedSite?.site ?? "do");
    autoPrune();
    const screenshots = input.screenshots ?? process.env.WIZ_BROWSER_SCREENSHOTS === "1";

    if (requestedHar) {
      const target = engineFor(engine, chromeState.browser ?? null).harTarget?.(chromeState) ?? chromeState.port;
      if (target === undefined) {
        throw new CliExit("`har` recording requires a local Chrome engine with a debugging port.");
      }
      const harPath = typeof requestedHar === "string" ? resolve(requestedHar) : resolve(harPathForLog(log));
      mkdirSync(dirname(harPath), { recursive: true, mode: 0o700 });
      harState = await startHarRecorder(target, harPath);
      throwIfAborted();
    }
    const files = valuesFromRecord(input.files).map((f) => ({ label: f.label, value: validateUploadPath(f.value) }));
    const serviceDesc = matchedSite?.description || matchedPb?.title || matchedSite?.site || "";

    const plan: Plan = {
      goal,
      values,
      ...(files.length ? { files } : {}),
      notes: [],
      attempt: 1,
      ...(facts.length ? { service: { description: serviceDesc, facts } } : {}),
      ...(input.recover ? { recover: true } : {}),
      ...(items.length ? { items, checklist: { done: [] } } : {}),
    };

    const viewInput: DoInput = matchedPb
      ? {
          ...input,
          focus: input.focus?.length ? input.focus : matchedPb.focus,
          skip: input.skip?.length ? input.skip : matchedPb.skip,
        }
      : input;

    const state: session.State = {
      ...chromeState,
      engine,
      log,
      task: hooks.task ?? null,
      meta: hooks.meta ?? null,
      har: harState,
      screenshots,
      start_url: startUrl,
      playbook: matchedPb?.id ?? null,
      site: matchedSite?.site ?? null,
      plan,
      view: buildView(viewInput),
      history: [],
      decisions: 0,
      ran: false,
      max_attempts: DEFAULT_MAX_ATTEMPTS,
      max_actions: input.max_actions ?? agent.Budget.MAX_ACTIONS,
      max_decisions: agent.Budget.MAX_DECISIONS,
      download_dir: input.download_dir ? resolve(input.download_dir) : null,
      allowed_domains: effectiveAllowed.length ? effectiveAllowed : null,
      read_only: mode === "read_only" ? { allow: input.allow_controls ?? [] } : null,
      explore:
        mode === "explore"
          ? {
              allow: input.allow_domains ?? [],
              max_total: input.max_total_actions ?? DEFAULT_EXPLORE_MAX_TOTAL,
              findings: [],
            }
          : null,
      page: null,
    };

    const attached = await attachDriver(state, input.auth ? null : startUrl, state.view, sid);
    release = attached.release;
    throwIfAborted();
    if (input.auth) {
      await attached.driver.restore(authStore.load(input.auth).state, startUrl);
      throwIfAborted();
    }
    state.page = await attached.driver.observe();
    throwIfAborted();
    const recorder = new Recorder(state.log);
    try {
      recorder.event("run_start", {
        goal: plan.goal,
        url: safeUrl(startUrl),
        task: state.task,
        playbook: state.playbook,
        mode,
      });
      recorder.event("page", pageEvent(state.page, 1));
      await agent.checkPage(attached.driver, recorder, "start", 1, state.page.url);
      throwIfAborted();
      if (state.screenshots) {
        await agent.captureScreenshot(attached.driver, recorder, 0, 1, "start", state.page.url, 0, true);
        throwIfAborted();
      }
    } finally {
      recorder.close();
    }
    const releaseDriver = release;
    release = undefined;
    await releaseDriver();
    throwIfAborted();
    pending.commit();
    session.save(state, sid);
    return state;
  } catch (error) {
    await release?.().catch(() => {});
    await detachPersistentDriver(sid).catch(() => {});
    forgetAllPagesClosed(sid);
    await stopHarOnce();
    await stopChromeOnce();
    throw error;
  } finally {
    pending.finish();
  }
}

/** Keeps the lesson a call carries in site memory, under the kind of page the session is on. */
export function recordHostLesson(state: session.State, input: DoInput): void {
  if (input.lesson && memoryEnabled() && state.page?.url) {
    new SiteMemory(undefined, memoryUseEnabled()).recordLesson(state.page.url, input.lesson);
  }
}

export function applySessionUpdates(state: session.State, input: DoInput): void {
  migrateLegacyPlan(state);
  const plan: Plan = state.plan;
  if (input.items?.length) {
    const problems = validateItems(input.items);
    if (problems.length) throw new CliExit(`Checklist items are invalid: ${problems.join("; ")}`);
    // An event item that stayed in the checklist keeps its done mark: editing the plan must not repeat a mutation.
    const carried = (plan.checklist?.done ?? []).filter((id) =>
      input.items?.some(
        (item) => item.id === id && (item.type === "event" || item.actor === "human" || item.actor === "host"),
      ),
    );
    plan.items = input.items;
    plan.checklist = { done: carried };
    state.checklist_plan_rejections = 0;
  }
  if (input.values) plan.values = mergeValues(plan.values ?? [], valuesFromRecord(input.values));
  if (input.files) {
    if (!engineFor(state.engine, state.browser ?? null).capabilities.files) throw new CliExit(NO_FILES);
    const incoming = valuesFromRecord(input.files).map((f) => ({ label: f.label, value: validateUploadPath(f.value) }));
    plan.files = mergeValues(plan.files ?? [], incoming);
  }
  if (input.goal && input.goal.trim() !== plan.goal) plan.goal = input.goal.trim();
  if (input.allow_controls?.length && state.read_only) {
    state.read_only.allow = [...new Set([...state.read_only.allow, ...input.allow_controls])];
  }
  if (input.note) {
    plan.instructions = [...(plan.instructions ?? []), input.note];
    if (!input.restart && (!input.url || input.url === state.page?.url) && state.page?.url) {
      plan.whole_urls = [...new Set([...(plan.whole_urls ?? []), String(state.page.url)])];
    }
  }
  recordHostLesson(state, input);
  if (input.restart) {
    const nextAttempt = (plan.attempt ?? 1) + 1;
    if (nextAttempt > state.max_attempts) {
      throw new CliExit(`Attempt limit (${state.max_attempts}) reached. Close session as blocked.`);
    }
    plan.attempt = nextAttempt;
    if (input.note) plan.notes = [...(plan.notes ?? []), input.note];
    state.decisions = 0;
  }
  if (input.human_done) {
    plan.instructions = [
      ...(plan.instructions ?? []),
      "The user completed the manual step in the browser. Continue from the current page.",
    ];
  }
  applyExternalChecklistCompletions(state, input);
  if (input.screenshots !== undefined) state.screenshots = input.screenshots;
  const newView = buildView(input);
  if (newView) state.view = newView;
}

/** One-time conversion for sessions persisted before checklist plans replaced steps/expect/list_mode. */
export function migrateLegacyPlan(state: session.State): void {
  const plan = state.plan as Plan & {
    expects?: string[];
    compare?: string | null;
    collect?: string | null;
    more?: string | null;
  };
  const items: Item[] = [...(plan.items ?? [])];
  const ids = new Set(items.map((item) => item.id));
  for (const [index, step] of (plan.steps ?? []).entries()) {
    const id = `legacy_step_${index + 1}`;
    if (ids.has(id)) continue;
    items.push({
      id,
      what: step.instruction,
      done_when: step.done_when || step.instruction,
      ...(index ? { requires: [`legacy_step_${index}`] } : {}),
      ...(step.actor === "human" ? { actor: "human" as const } : {}),
    });
    ids.add(id);
  }
  for (const [index, expect] of (plan.expects ?? []).entries()) {
    const id = `legacy_expect_${index + 1}`;
    if (ids.has(id)) continue;
    items.push({ id, what: `Goal condition: ${expect}`, done_when: expect });
    ids.add(id);
  }
  if (plan.compare && !ids.has("legacy_compare")) {
    items.push({
      id: "legacy_compare",
      what: `Compare the list for ${plan.compare}`,
      done_when: `The best list item for ${plan.compare} is identified`,
      kind: "compare",
      kind_args: { criterion: plan.compare, ...(plan.more ? { more: plan.more } : {}) },
    });
    ids.add("legacy_compare");
  }
  if (plan.collect && !ids.has("legacy_collect")) {
    items.push({
      id: "legacy_collect",
      what: `Collect list items matching ${plan.collect}`,
      done_when: `All list items matching ${plan.collect} are collected`,
      kind: "collect",
      kind_args: { criterion: plan.collect, ...(plan.more ? { more: plan.more } : {}) },
    });
    ids.add("legacy_collect");
  }
  if (items.length) plan.items = items;
  if (plan.compared && ids.has("legacy_compare")) {
    plan.checklist = { done: [...new Set([...(plan.checklist?.done ?? []), "legacy_compare"])] };
  }
  if (plan.collected && ids.has("legacy_collect")) {
    plan.checklist = { done: [...new Set([...(plan.checklist?.done ?? []), "legacy_collect"])] };
  }
  delete plan.steps;
  delete plan.expects;
  delete plan.compare;
  delete plan.collect;
  delete plan.more;
}

/** Human/host work is only completed by an explicit host report, never by Jev's choice. */
export function applyExternalChecklistCompletions(state: session.State, input: DoInput): void {
  const plan: Plan = state.plan;
  const ids = [...new Set(input.completed_items ?? [])];
  const pending = (state.pending_checklist_items ?? []) as string[];
  if (input.human_done) {
    const nextHuman = pending.find((id) => plan.items?.some((item) => item.id === id && item.actor === "human"));
    if (nextHuman) ids.unshift(nextHuman);
  }
  if (!ids.length) return;
  if (!plan.items?.length) throw new CliExit("`completed_items` requires an active checklist.");
  const notPending = ids.filter((id) => !pending.includes(id));
  if (notPending.length) {
    throw new CliExit(`Items are not awaiting external completion: ${notPending.join(", ")}`);
  }
  const checklist = new Checklist(plan);
  if (state.page) checklist.evaluate(state.page);
  const problems = checklist.applyExternalCompletion([...new Set(ids)]);
  if (problems.length) throw new CliExit(`Checklist completion was rejected: ${problems.join("; ")}`);
  state.pending_checklist_items = pending.filter((id) => !ids.includes(id));
}
