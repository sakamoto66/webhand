/**
 * `browser_do` / `webhand do`: unified goal-driven Jev execution.
 *
 * - Auto-opens an isolated session if none is active
 * - Auto-matches approved Playbooks & injects Site Memory directly into Jev (0 Host LLM tokens)
 * - Runs Jev's hybrid DOM + Vision loop with optional list compare/collect and self-verification
 * - Supports `close: true` for 1-turn one-shot completion
 */

import { MAX_ITEMS, validateItems } from "../agent/checklist.ts";
import * as agent from "../agent/index.ts";
import * as readonly from "../agent/readonly.ts";
import { missingNumericValue } from "../agent/value-guard.ts";
import { BUDGET, FAILED, type Hooks, OK, UNCERTAIN } from "../commands/context.ts";
import type { Recorder } from "../core/metrics.ts";
import type { HistoryEntry, Item, Page, Plan, Policy } from "../core/types.ts";
import type { Driver } from "../ipc/remote.ts";
import { type Collector, collectScan } from "../scans/collect.ts";
import { type Comparer, compareScan } from "../scans/compare.ts";
import { loadMore } from "../scans/more.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import {
  matchPlaybooks,
  type Playbook,
  resolvePlaybookUrl,
  type SiteProfile,
  siteForPlaybook,
} from "../storage/playbook.ts";
import * as session from "../storage/session.ts";
import {
  applyExternalChecklistCompletions,
  applyItemEdits,
  applySessionUpdates,
  migrateLegacyPlan,
  openNewSession,
} from "./do-session.ts";
import {
  attachDriver,
  compactElements,
  compactPageText,
  exploreActionsLeft,
  getHooks,
  isSessionClosing,
  jevDiagnostic,
  loadCheckedPlaybook,
  recordFindings,
  runSessionOp,
  saveActiveSession,
  sessionArtifacts,
  throwIfOpAborted,
  useSession,
  withPolicyRecorder,
} from "./runtime.ts";
import { executeSession } from "./session.ts";
import type { DoInput, DoResult, DoStatus } from "./types.ts";

const OUTCOME_STATUS: Record<string, DoStatus> = {
  [agent.GOAL_REPORTED]: "done",
  [agent.NEEDS_PLAN]: "needs_plan",
  [agent.PLAN_INVALID]: "plan_invalid",
  [agent.NEEDS_VALUE]: "needs_value",
  [agent.NEEDS_HUMAN]: "needs_human",
  [agent.ESCALATE]: "escalate",
  [agent.STUCK]: "stuck",
  [agent.BLOCKED]: "blocked",
  [agent.READ_ONLY]: "read_only",
  [agent.UNCERTAIN]: "uncertain",
  [agent.ATTEMPT_BUDGET]: "budget",
  [agent.JEV_FAILED]: "jev_failed",
};

/** List-shape evidence read deterministically from the opened page, so the host need not guess how a list loads. */
function pageEvidence(page: Page | null | undefined) {
  const actions: Array<Record<string, unknown>> = Array.isArray(page?.actions) ? page.actions : [];
  const labels = actions.map((action) => (typeof action.label === "string" ? action.label : "")).filter(Boolean);
  const text = typeof page?.text === "string" ? page.text : "";
  const terminalMarkers = text
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        line.length <= 120 &&
        /shown\.?$|scroll down for more|no more|end of (the )?(list|table|results)/i.test(line),
    )
    .slice(0, 5);
  const paginationControls = [
    ...new Set(labels.filter((label) => /next page|previous page|show more|load more|show all/i.test(label))),
  ].slice(0, 5);
  const scroll = (page?.scroll ?? {}) as { h?: number; height?: number };
  return {
    scrollable: typeof scroll.height === "number" && typeof scroll.h === "number" && scroll.height > scroll.h,
    pagination_controls: paginationControls,
    terminal_markers: terminalMarkers,
    visible_actions: actions.length,
  };
}

type PageEvidence = ReturnType<typeof pageEvidence>;

/** A starting skeleton for whole-list goals; the host edits, exempts, or replaces it freely. */
function suggestedItems(goal: string, evidence: PageEvidence, fieldLabels: string[] = []): Item[] | undefined {
  const wholeListGoal =
    /\b(all|every|whole|entire|lowest|highest|cheapest|most|best)\b/i.test(goal) ||
    /全て|すべて|全件|最低|最安|最高|最大|一番/.test(goal);
  const hasList =
    evidence.scrollable || evidence.pagination_controls.length > 0 || evidence.terminal_markers.length > 0;
  // Search-then-act goals: the search term must appear as a case-sensitive predicate (event type,
  // so a later page cannot un-mark it) before Jev judges the search done from a similar heading.
  const searchTerm = goal.match(/search for\s+([A-Z][\w-]*(?:\s+[A-Z][\w-]*)*)/i)?.[1];
  if ((!wholeListGoal || !hasList) && searchTerm && fieldLabels.length > 0) {
    return [
      {
        id: "search_submit",
        what: `Search submitted for ${searchTerm}`,
        done_when: `text:${searchTerm}`,
        kind: "act",
        type: "event",
      },
      {
        id: "goal_state",
        what: "The stopping state described by the goal is shown",
        done_when: "The stopping state described by the goal is visible",
        kind: "condition",
        requires: ["search_submit"],
      },
    ];
  }
  if (!wholeListGoal || !hasList) return undefined;
  const terminal = evidence.terminal_markers[0];
  return [
    {
      id: "collect_all",
      what: "Every entry in the list on this page is loaded, scrolling/loading/paging until no new entries appear",
      done_when: terminal ? `text:${terminal}` : "The end of the list is reached and no new entries load",
      kind: "collect",
      kind_args: {
        criterion: "every entry in the list on this page",
        more: "scroll to the end repeatedly, press the next-page/show-more control when present, until no new entries appear; then report every entry",
        max_pages: 25,
      },
    },
    {
      id: "find_best",
      what: "The entry that best meets the goal is identified from the collected entries",
      done_when: "The best entry and the evidence for it are known from the full collected list",
      kind: "compare",
      requires: ["collect_all"],
      kind_args: { criterion: "the entry that best satisfies the goal over all collected entries" },
    },
    {
      id: "choose_best",
      what: "Act on the identified entry only",
      done_when: "The goal's stopping state is shown after acting on the identified entry",
      kind: "act",
      requires: ["collect_all", "find_best"],
    },
  ];
}

/** What the host agent needs to write a checklist for a new session: the page, its fields, and the item format. */
function planRequest(state: session.State): NonNullable<DoResult["plan_request"]> {
  const secret = (action: Record<string, unknown>): boolean =>
    /password|passwd|パスワード/i.test(
      [action.role, action.type, action.label, action.placeholder].filter(Boolean).join(" "),
    );
  const fields = ((state.page?.actions ?? []) as Record<string, unknown>[])
    .filter((action) => ["fill", "select", "upload"].includes(String(action.kind)))
    .filter((action) => !secret(action))
    .map((action) => {
      const field: Record<string, unknown> = { kind: action.kind, label: action.label };
      for (const key of ["role", "placeholder", "pattern", "value", "current_value", "options"]) {
        if (action[key] !== undefined && action[key] !== "") field[key] = action[key];
      }
      return field;
    });
  const evidence = pageEvidence(state.page);
  const suggested = suggestedItems(
    state.plan.goal,
    evidence,
    fields.map((field) => String(field.label ?? "")).filter(Boolean),
  );
  return {
    goal: state.plan.goal,
    url: String(state.page?.url ?? ""),
    title: String(state.page?.title ?? ""),
    fields,
    page_evidence: evidence,
    ...(suggested ? { suggested_items: suggested } : {}),
    format: [
      "checklist: [{ id, what, done_when, requires?, kind?, kind_args?, actor?, type? }]",
      "id: 1-32 letters, digits, _ or - (the host agent's own; other items refer to it)",
      "what: what must become true, in words; do not write how",
      "done_when: a check expectation (field:, checked:, count:, url:, title:, text:, no-text:) whenever the goal names a visible state, value, or end-of-list marker; otherwise a sentence Jev judges",
      "requires: an AND of ids; an entry that is an array is an OR of those ids",
      "kind: act (default), condition, compare, collect, or read (read uses the host's browser_read)",
      "compare/collect kind_args: { criterion, more?, max_pages?, max_scrolls? (scan budgets, clamped to 50 pages / 300 scrolls) }",
      "whole-list goals (all/every/lowest/highest over a loaded list): enumeration as a collect item whose kind_args.more tells the scan to scroll/load/page until no new entries appear, then compare/act items that require it; a scan that stops short of the end does not complete the item",
      "page_evidence: list shape detected on this page (scrollable, pagination controls, end-of-list markers); use it to choose collect/compare items and terminal predicates",
      "suggested_items (when present): a starting skeleton for a whole-list goal; edit, exempt, or replace it freely",
      "values: supply a value for every field the goal sets, by the labels in fields; omit a label only when the goal gives it no value",
      "actor: agent (default), human (a person acts in the window), host (work outside the browser)",
      "type: state (default, judged again on every page) or event (stays done once seen done)",
      `at most ${MAX_ITEMS} items`,
    ],
  };
}

function summarizeActions(history: HistoryEntry[], sinceIndex: number): string[] {
  return history.slice(sinceIndex).map((h) => {
    const label = h.action ? JSON.stringify(String(h.action).slice(0, 50)) : "";
    const op = String(h.operation ?? h.kind ?? "").toUpperCase();
    const changed = h.page_changed === false ? " (no change)" : "";
    return `${op}${label ? ` ${label}` : ""}${changed}`;
  });
}

/** Host-set scan budgets from `kind_args`, clamped to service ceilings; unset keeps the scan defaults. */
export function scanCaps(item: Item): { maxPages?: number; maxScrolls?: number } {
  const clamp = (value: number | undefined, ceiling: number) =>
    value === undefined || !Number.isFinite(value) ? undefined : Math.min(ceiling, Math.max(1, Math.floor(value)));
  return {
    maxPages: clamp(item.kind_args?.max_pages, 50),
    maxScrolls: clamp(item.kind_args?.max_scrolls, 300),
  };
}

/** The last currency amount in a row text (prices are usually the last column), if any. */
function rowAmount(text: string): number | undefined {
  const amounts = [
    ...text.matchAll(/(?:€|\$|£|USD|EUR)\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:€|EUR|USD|dollars?)/gi),
  ];
  if (!amounts.length) return undefined;
  const last = amounts[amounts.length - 1];
  const raw = last[1] ?? last[2];
  const value = raw ? Number(raw.replace(/,/g, "")) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Cross-checks a compare scan's best entry against the rows a completed collect scan saw:
 * for a lowest/highest criterion over currency-priced rows, the best entry's amount must be
 * the extremum across all collected rows. Unparseable shapes are left unchecked.
 */
export function compareCrossCheck(
  criterion: string,
  best: string | null,
  rows: string[] | undefined,
): { checked: boolean; ok: boolean; detail?: string } {
  const unchecked = { checked: false, ok: true };
  if (!best || !rows?.length) return unchecked;
  const direction = /lowest|cheapest|minimum|least|smallest/i.test(criterion)
    ? "lowest"
    : /highest|maximum|most|largest|greatest/i.test(criterion)
      ? "highest"
      : null;
  if (!direction) return unchecked;
  const valued = rows
    .map((row) => ({ row, value: rowAmount(row) }))
    .filter((entry): entry is { row: string; value: number } => entry.value !== undefined);
  if (valued.length < 2 || valued.length < rows.length / 2) return unchecked;
  const extremum =
    direction === "lowest"
      ? Math.min(...valued.map((entry) => entry.value))
      : Math.max(...valued.map((entry) => entry.value));
  const name = (best.split(" — ")[0] ?? best).replace(/^(choose|select|view|open)\s+/i, "").trim();
  const bestRow = valued.find((entry) => entry.row.includes(name));
  if (!name || !bestRow) return unchecked;
  if (bestRow.value === extremum) return { checked: true, ok: true };
  return {
    checked: true,
    ok: false,
    detail:
      `compare best "${name}" (${bestRow.value}) is not the ${direction} collected price (${extremum}) ` +
      `across ${rows.length} collected rows; replan the comparison or choose from the collected rows`,
  };
}

async function runChecklistScan(
  state: session.State,
  driver: Driver,
  policy: Policy,
  recorder: Recorder,
  item: Item,
): Promise<{ page: Page; completed: boolean; stopped?: string }> {
  const plan: Plan = state.plan;
  const ro = readonly.inForce(state);
  const refuse = ro ? (act: Parameters<typeof readonly.refusal>[0]) => readonly.refusal(act, ro) : null;
  const criterion = item.kind_args?.criterion?.trim();
  if (!criterion) throw new Error(`Checklist ${item.kind} item ${item.id} has no criterion`);
  const more = item.kind_args?.more
    ? loadMore(
        driver,
        policy as unknown as Parameters<typeof loadMore>[1],
        plan,
        item.kind_args.more,
        recorder,
        plan.attempt ?? 1,
        refuse,
      )
    : null;
  const caps = scanCaps(item);
  const savedResume = (plan.scan_resume?.[item.id] ?? null) as {
    url?: string | null;
    y?: number;
    seen?: string[];
    items?: string[];
    matched?: number;
    best?: unknown;
  } | null;
  if (item.kind === "compare") {
    const { compared, page } = await compareScan(driver, policy as unknown as Comparer, plan, criterion, recorder, {
      attempt: plan.attempt ?? 1,
      loadMore: more,
      maxPages: caps.maxPages,
      maxScrolls: caps.maxScrolls,
      resume: savedResume
        ? {
            url: savedResume.url ?? null,
            y: savedResume.y ?? 0,
            best: (savedResume.best as never) ?? null,
          }
        : null,
    });
    plan.compared = {
      criterion,
      best: compared.best,
      rounds: compared.rounds,
      stopped: compared.stopped,
      ...(compared.pages ? { pages: compared.pages } : {}),
    };
    if (compared.stopped === "bottom") {
      if (plan.scan_resume) delete plan.scan_resume[item.id];
    } else {
      plan.scan_resume = { ...(plan.scan_resume ?? {}), [item.id]: compared.resume ?? null };
    }
    state.page = page;
    const cross = compareCrossCheck(criterion, compared.best, plan.collected_rows);
    return {
      page,
      completed: compared.stopped === "bottom" && cross.ok,
      stopped: compared.stopped,
      ...(cross.detail ? { detail: cross.detail } : {}),
    };
  }
  if (item.kind === "collect") {
    const { collected, page } = await collectScan(driver, policy as unknown as Collector, plan, criterion, recorder, {
      attempt: plan.attempt ?? 1,
      loadMore: more,
      maxPages: caps.maxPages,
      maxScrolls: caps.maxScrolls,
      resume: savedResume
        ? {
            url: savedResume.url ?? null,
            y: savedResume.y ?? 0,
            seen: savedResume.seen ?? [],
            items: savedResume.items ?? [],
            matched: savedResume.matched ?? 0,
          }
        : null,
    });
    plan.collected = {
      criterion,
      items: collected.items,
      matched: collected.matched,
      seen: collected.seen,
      rounds: collected.rounds,
      stopped: collected.stopped,
      ...(collected.pages ? { pages: collected.pages } : {}),
    };
    if (collected.stopped === "bottom") {
      if (plan.scan_resume) delete plan.scan_resume[item.id];
      if (collected.seenRows && collected.seenRows.length <= 1000) plan.collected_rows = collected.seenRows;
    } else {
      plan.scan_resume = { ...(plan.scan_resume ?? {}), [item.id]: collected.resume ?? null };
    }
    state.page = page;
    return { page, completed: collected.stopped === "bottom", stopped: collected.stopped };
  }
  return { page: state.page, completed: true };
}

function resolvePlaybookContext(input: DoInput, hasSession: boolean) {
  let matchedPb: Playbook | null = null;
  let matchedSite: SiteProfile | null = null;
  let domainFacts: string[] = [];
  let allowedDomains: string[] = [];
  let viewport: string | undefined;
  if (input.playbook) {
    matchedPb = loadCheckedPlaybook(input.playbook, {
      allowDraft: input.allow_draft,
      draftMessage: 'Playbook "{id}" is still draft. Approve it first or pass allow_draft=true for a trial.',
    });
    const parentSite = siteForPlaybook(matchedPb);
    if (parentSite && (parentSite.status === "approved" || input.allow_draft)) {
      matchedSite = parentSite;
    }
    domainFacts = [...new Set([...(matchedSite?.facts ?? []), ...matchedPb.facts])];
    allowedDomains = [...new Set([...(matchedSite?.allowed_domains ?? []), ...matchedPb.allowed_domains])];
    viewport = matchedPb.viewport ?? matchedSite?.viewport;
  } else if (!hasSession) {
    const auto = matchPlaybooks(input.url, input.goal, process.cwd(), input.params ?? {});
    matchedPb = auto.matched;
    matchedSite = auto.matchedSite;
    domainFacts = auto.domainFacts;
    allowedDomains = auto.allowedDomains;
    viewport = auto.matched?.viewport ?? auto.viewport;
  }
  return { matchedPb, matchedSite, domainFacts, allowedDomains, viewport };
}

function buildDoResult(
  state: session.State,
  sid: string,
  beforeCount: number,
  agentResult: agent.AgentResult,
): DoResult {
  const status: DoStatus = OUTCOME_STATUS[agentResult.outcome] ?? "error";
  const needElements = status !== "done";
  return {
    status,
    session: sid,
    url: String(state.page?.url ?? ""),
    title: String(state.page?.title ?? ""),
    attempt: state.plan.attempt ?? 1,
    actions: summarizeActions(state.history, beforeCount),
    text: compactPageText(state.page),
    ...(needElements ? { elements: compactElements(state.page).items } : {}),
    ...(status !== "done"
      ? {
          needs: {
            ...(agentResult.detail ? { why: agentResult.detail } : {}),
            ...(agentResult.field ? { field: agentResult.field } : {}),
            ...(agentResult.pending_items?.length ? { pending_items: agentResult.pending_items } : {}),
          },
        }
      : {}),
    ...(state.plan.compared ? { compared: state.plan.compared } : {}),
    ...(state.plan.collected ? { collected: state.plan.collected } : {}),
    ...(agentResult.checklist ? { checklist: agentResult.checklist } : {}),
    ...(state.playbook ? { matched_playbook: state.playbook } : {}),
    ...(state.site ? { matched_site: state.site } : {}),
    ...(state.explore ? { signals_count: state.explore.findings?.length ?? 0 } : {}),
    log: state.log,
    ...sessionArtifacts(state),
    exit_code:
      status === "uncertain" ? UNCERTAIN : status === "budget" ? BUDGET : status === "plan_invalid" ? FAILED : OK,
  };
}

export async function executeDo(input: DoInput, hooksOverride?: Hooks, parentSignal?: AbortSignal): Promise<DoResult> {
  const sid = useSession(input.session);
  const hooks = getHooks(hooksOverride);
  return await runSessionOp(
    sid,
    async ({ signal, markClosing }) => {
      let state = session.load(sid);
      const isNewSession = !state;
      if (state) migrateLegacyPlan(state);
      // The external name is `checklist`/`checklist_edits`; `items`/`item_edits` remain as aliases.
      const rawItems = input.checklist ?? input.items;
      const rawEdits = input.checklist_edits ?? input.item_edits;
      // Delta edits merge onto the checklist this call carries, else the session checklist.
      const editedItems = rawEdits ? applyItemEdits(rawItems ?? state?.plan.items ?? [], rawEdits) : rawItems;
      const effectiveInput = editedItems ? { ...input, items: editedItems } : input;
      const itemProblems = effectiveInput.items?.length ? validateItems(effectiveInput.items) : [];
      const invalidItems = itemProblems.length ? itemProblems.join("; ") : null;
      // A rejected checklist is sent back to the host agent with the page, not thrown away.
      const safeInput = invalidItems ? { ...effectiveInput, items: undefined } : effectiveInput;
      const { matchedPb, matchedSite, domainFacts, allowedDomains, viewport } = resolvePlaybookContext(
        effectiveInput,
        Boolean(state),
      );

      if (!state) {
        state = await openNewSession(
          sid,
          safeInput,
          hooks,
          matchedPb,
          matchedSite,
          domainFacts,
          allowedDomains,
          viewport,
          signal,
        );
        if (input.completed_items?.length || input.human_done) applyExternalChecklistCompletions(state, input);
      } else applySessionUpdates(state, safeInput);
      migrateLegacyPlan(state);
      // Exempting every item leaves an empty checklist, which pauses for a new plan below.
      if (rawEdits && editedItems !== rawItems && editedItems?.length === 0) state.plan.items = [];
      // The first MCP call on a new session always pauses at needs_plan after opening the page
      // (H1 goal/url -> open -> needs_plan -> host writes checklist -> evaluate), unless an
      // approved playbook already supplied the checklist. A checklist sent on that first call
      // is dropped; the host resends it on the next call after seeing the page evidence.
      const forcedPlan = Boolean(input.via_mcp && isNewSession && !matchedPb);
      if (forcedPlan) {
        state.plan.items = [];
        state.plan.checklist = { done: [] };
      }
      // Any active session without a checklist must pause for the host to write one.
      const needsPlan = Boolean(invalidItems) || forcedPlan || !state.plan.items?.length;

      const beforeCount = state.history.length;
      // Snapshot for the return delta: a replan call on an unchanged page need not resend its text.
      const hadSession = beforeCount > 0 || Boolean(state.plan.checklist?.done?.length);
      const beforeUrl = typeof state.page?.url === "string" ? state.page.url : null;
      const beforeText = typeof state.page?.text === "string" ? state.page.text : null;
      const beforeDone = new Set<string>(state.plan.checklist?.done ?? []);
      const rawTargetUrl = input.restart
        ? state.start_url
        : input.url && input.url !== state.page?.url
          ? input.url
          : null;
      const targetUrl =
        rawTargetUrl && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawTargetUrl)
          ? resolvePlaybookUrl(rawTargetUrl, process.cwd(), { mustExist: true })
          : rawTargetUrl;
      const { driver, release } = await attachDriver(state, targetUrl, state.view, sid);
      const memory = memoryEnabled() ? new SiteMemory(undefined, memoryUseEnabled()) : undefined;
      const captureShots =
        typeof state.screenshots === "boolean" ? state.screenshots : process.env.WEBHAND_SCREENSHOTS === "1";

      let agentResult: agent.AgentResult;
      try {
        throwIfOpAborted(signal);
        agentResult = await withPolicyRecorder(
          state.log,
          async (policy, recorder) => {
            try {
              if (targetUrl) {
                state.page = await driver.observe();
                throwIfOpAborted(signal);
              }
              if (input.restart && captureShots) {
                await agent.captureScreenshot(
                  driver,
                  recorder,
                  state.history.length,
                  state.plan.attempt ?? 1,
                  "restart",
                  state.page?.url,
                  0,
                  true,
                );
                throwIfOpAborted(signal);
              }
              if (needsPlan) {
                const rejections = invalidItems ? (Number(state.checklist_plan_rejections) || 0) + 1 : 0;
                if (invalidItems) state.checklist_plan_rejections = rejections;
                const tooManyRejections = rejections > 2;
                const request = planRequest(state);
                recorder.event("needs_plan", {
                  attempt: 1,
                  fields: request.fields.length,
                  ...(invalidItems ? { rejected: true } : {}),
                  ...(invalidItems ? { rejection_count: rejections } : {}),
                });
                return {
                  outcome: tooManyRejections ? agent.PLAN_INVALID : agent.NEEDS_PLAN,
                  detail: invalidItems
                    ? tooManyRejections
                      ? `checklist rejected more than 2 times; start a new session after correcting the items: ${invalidItems}`
                      : `items were rejected (correction ${rejections} of 2): ${invalidItems}`
                    : forcedPlan
                      ? "first call on a new session: the page is open; write the checklist for this page from the fields/evidence below and call again with checklist"
                      : "write the checklist for this page and call again with checklist",
                  page: state.page,
                  actions: 0,
                  decisions: 0,
                  elapsed_ms: 0,
                };
              }
              // A stepper reaches its number by clicks alone, so no fill ever asks for a value mid-loop and
              // ValueGuard would stay blind. Ask up front instead: the host re-calls with values, or accepts
              // the shown number by supplying it.
              const numericMissing = missingNumericValue(state.page, state.plan);
              if (numericMissing) {
                recorder.event("needs_value", {
                  attempt: state.plan.attempt ?? 1,
                  label: numericMissing.field.label,
                });
              }
              const res: agent.AgentResult = numericMissing
                ? {
                    outcome: agent.NEEDS_VALUE,
                    detail: numericMissing.detail,
                    field: numericMissing.field,
                    page: state.page,
                    actions: 0,
                    decisions: 0,
                    elapsed_ms: 0,
                  }
                : await agent.runAgent(
                    driver,
                    policy,
                    state.plan,
                    recorder,
                    new agent.Budget(
                      exploreActionsLeft(state) !== null
                        ? Math.min(state.max_actions, exploreActionsLeft(state) as number)
                        : state.max_actions,
                      state.max_decisions,
                    ),
                    {
                      history: state.history,
                      page: state.page,
                      decisions: state.decisions,
                      onChange: (p: Page) => {
                        state.page = p;
                      },
                      onDecision: (count: number) => {
                        state.decisions = count;
                      },
                      memory,
                      readOnly: readonly.inForce(state),
                      screenshots: captureShots,
                      signal,
                      runChecklistAction: (item, _page) => runChecklistScan(state, driver, policy, recorder, item),
                    },
                  );

              throwIfOpAborted(signal);
              state.page = res.page;
              if (res.pending_items?.length) state.pending_checklist_items = res.pending_items;
              state.ran = true;
              recordFindings(state, driver, recorder);
              if (agent.CHECKED_OUTCOMES.includes(res.outcome)) {
                await agent.checkPage(driver, recorder, "escalation", state.plan.attempt ?? 1, state.page.url);
                throwIfOpAborted(signal);
              }
              if (res.jev) recorder.event("jev_failed", { attempt: state.plan.attempt ?? 1, ...res.jev });
              return res;
            } catch (error) {
              if (!signal.aborted && !isSessionClosing(sid) && session.load(sid)) {
                const err = error instanceof Error ? error : new Error(String(error));
                recorder.event("error", { message: err.message, ...jevDiagnostic(err) });
              }
              // Persist progress made before the error (e.g. StalePage("Every tab is closed")),
              // unless a concurrent shutdown already cleared or is closing the session.
              saveActiveSession(sid, state);
              throw error;
            }
          },
          { signal, sessionId: sid },
        );
      } finally {
        await release();
      }

      // Persist the loop's final done set (state items judged by Jev are not rebuilt from the plan
      // alone), so a later done-close can tell judged-done items from never-completed ones.
      if (agentResult.checklist) state.plan.checklist = { done: [...agentResult.checklist.done] };
      saveActiveSession(sid, state);
      const result = buildDoResult(state, sid, beforeCount, agentResult);
      if (hadSession) {
        const textChanged =
          beforeText === null || typeof state.page?.text !== "string" || state.page.text !== beforeText;
        result.delta = {
          ...(agentResult.checklist
            ? {
                checklist_newly_done: agentResult.checklist.done.filter((id) => !beforeDone.has(id)),
              }
            : {}),
          page_url_changed: beforeUrl !== null && state.page?.url !== beforeUrl,
          page_text_changed: textChanged,
          ...(!textChanged ? { text_unchanged: true } : {}),
        };
        if (!textChanged) {
          delete result.text;
          delete result.elements;
        }
      }
      if (agentResult.outcome === agent.NEEDS_PLAN) result.plan_request = planRequest(state);
      if (input.close && result.status === "done" && !signal.aborted && !isSessionClosing(sid)) {
        markClosing();
        const closed = await executeSession(
          { action: "close", session: sid, status: "done", reason: agentResult.detail ?? "Goal completed" },
          hooks,
        );
        if (closed.status !== "already_closed") {
          result.closed = true;
        }
        result.log = closed.log ?? result.log;
        if (closed.har) result.har = closed.har;
        if (closed.screenshots) result.screenshots = closed.screenshots;
      }
      return result;
    },
    parentSignal,
  );
}
