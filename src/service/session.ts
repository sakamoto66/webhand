/**
 * `browser_session` / `webhand session`: session lifecycle, saved profiles, and saved logins (`auth`).
 */

import { existsSync } from "node:fs";
import { Checklist } from "../agent/checklist.ts";
import * as agent from "../agent/index.ts";
import { Browser } from "../browser/index.ts";
import { CliExit, deps, type Hooks } from "../commands/context.ts";
import { Recorder, safeUrl } from "../core/metrics.ts";
import type { Item } from "../core/types.ts";
import { listProfiles, profileDir, resolveChromeHost } from "../engines/chrome.ts";
import { stopHarRecorder } from "../har/session.ts";
import * as authStore from "../storage/auth.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import * as session from "../storage/session.ts";
import {
  abortSessionForShutdown,
  allPagesClosedFor,
  attachDriver,
  detachPersistentDriver,
  forgetAllPagesClosed,
  getActiveSessionOpIds,
  getHooks,
  getPendingOpeningIds,
  liveDriverFor,
  liveSessionIds,
  markCloseQueued,
  markSessionClosing,
  registerInteractiveAbort,
  requireActiveSession,
  resolveEngine,
  sessionArtifacts,
  useSession,
  waitForNonClosingSessionOps,
} from "./runtime.ts";
import type { SessionAction, SessionInput, SessionResult } from "./types.ts";

const ALLOWED_CLOSE_STATUSES = new Set<string>(["done", "blocked", "budget", "error", "abandoned"]);
const closingSessions = new Map<string, Promise<SessionResult>>();

type ShutdownCloseHooksResolver = (
  sessionId: string,
  state: session.State,
) =>
  | Promise<{ hooks?: Hooks; after?: () => Promise<void> | void }>
  | { hooks?: Hooks; after?: () => Promise<void> | void };

function handleList(): SessionResult {
  const sessions = session.active().map(([id, st]) => ({
    id,
    url: String(st.page?.url ?? st.start_url ?? ""),
    goal: String(st.plan?.goal ?? ""),
    attempt: Number(st.plan?.attempt ?? 1),
  }));
  return { action: "list", sessions };
}

async function runVerifyHook(
  sid: string,
  state: session.State,
  hooks: Hooks,
): Promise<{ verified: boolean | null; evidence: unknown }> {
  if (!hooks.verify || !state.page) return { verified: null, evidence: undefined };
  let release: (() => Promise<void>) | undefined;
  try {
    const attached = await attachDriver(state, null, state.view, sid);
    release = attached.release;
    const raw = await hooks.verify(attached.driver as unknown as Browser, state);
    if (raw && typeof raw === "object" && "success" in raw) {
      return { verified: raw.success as boolean | null, evidence: (raw as { evidence?: unknown }).evidence };
    }
    return { verified: typeof raw === "boolean" ? raw : null, evidence: undefined };
  } catch (error) {
    return { verified: false, evidence: error instanceof Error ? error.message : String(error) };
  } finally {
    await release?.().catch(() => {});
  }
}

async function performClose(
  sid: string,
  input: SessionInput,
  hooks: Hooks,
  internal?: { shutdownFallback?: boolean },
): Promise<SessionResult> {
  const state = session.load(sid);
  if (!state) {
    forgetAllPagesClosed(sid);
    return { action: "close", session: sid, status: "already_closed", note: `No active session "${sid}".` };
  }
  markSessionClosing(sid, true);
  try {
    const live = liveDriverFor(sid);
    if (live instanceof Browser) await live.flushPendingPageCloses();
    const rawClosed = allPagesClosedFor(sid);
    const effectivePageClosed =
      rawClosed && live instanceof Browser
        ? live.disconnectedUnexpectedly() || live.hasOpenTabs()
          ? undefined
          : rawClosed
        : rawClosed;

    const status = internal?.shutdownFallback
      ? effectivePageClosed
        ? "closed_by_page"
        : "shutdown"
      : (input.status ?? "done");
    const reason =
      input.reason ??
      (status === "done"
        ? "Completed"
        : status === "closed_by_page"
          ? "Page closed itself"
          : status === "shutdown"
            ? "MCP exited without session close"
            : status);
    // Once all tabs have closed, verify() has no live page to read: record the fact, do not attempt it.
    const { verified, evidence } = effectivePageClosed
      ? { verified: null, evidence: undefined }
      : await runVerifyHook(sid, state, hooks);

    const harResult =
      state.har && typeof state.har === "object" ? await stopHarRecorder(state.har).catch(() => null) : null;
    if (
      ((status === "done" && !effectivePageClosed && verified !== false) ||
        (status === "shutdown" && verified === true)) &&
      memoryEnabled() &&
      Array.isArray(state.history) &&
      state.history.length > 0
    ) {
      try {
        new SiteMemory(undefined, memoryUseEnabled()).confirm(state.history);
      } catch {
        // Memory I/O failures must never abort run_end recording.
      }
    }

    const actionsCount = agent.executed(state.history ?? []).length;
    const runEvidence = effectivePageClosed
      ? {
          page_closed: true,
          page_closed_url: safeUrl(effectivePageClosed.url),
          snapshot_url: safeUrl(state.page?.url),
          snapshot_title: state.page?.title ?? null,
          snapshot_step: actionsCount,
        }
      : evidence;

    try {
      const recorder = new Recorder(state.log);
      try {
        recorder.event("run_end", {
          status,
          reason,
          attempts: state.plan?.attempt ?? 1,
          actions: actionsCount,
          decisions: state.decisions ?? 0,
          verified,
          ...(input.exempt_items?.length ? { exempted_items: input.exempt_items } : {}),
          ...(harResult && !harResult.error ? { har_entries: harResult.entries } : {}),
          ...(harResult?.error ? { har_error: harResult.error } : {}),
          ...(runEvidence !== undefined ? { evidence: runEvidence } : {}),
        });
      } finally {
        recorder.close();
      }
    } finally {
      await detachPersistentDriver(sid).catch(() => {});
      await session.stopChrome(state).catch(() => {});
      session.clear(sid);
      forgetAllPagesClosed(sid);
    }

    return {
      action: "close",
      session: sid,
      status,
      attempts: state.plan?.attempt ?? 1,
      log: state.log,
      ...sessionArtifacts(state),
      ...(verified !== null && !hooks.hideVerified ? { verified } : {}),
    };
  } finally {
    markSessionClosing(sid, false);
  }
}

async function closeSessionInternal(
  sid: string,
  input: SessionInput,
  hooks: Hooks,
  internal?: { shutdownFallback?: boolean },
): Promise<{ result: SessionResult; waitedForInProgress: boolean }> {
  let waitedForInProgress = false;
  while (true) {
    const inProgress = closingSessions.get(sid);
    if (!inProgress) break;
    waitedForInProgress = true;
    await inProgress.catch(() => {});
    if (!internal?.shutdownFallback || !session.load(sid)) {
      return {
        result: { action: "close", session: sid, status: "already_closed", note: `No active session "${sid}".` },
        waitedForInProgress,
      };
    }
  }
  const run = (async () => {
    if (!internal?.shutdownFallback) {
      markCloseQueued(sid, true);
      try {
        await waitForNonClosingSessionOps(sid);
      } finally {
        markCloseQueued(sid, false);
      }
    }
    return await performClose(sid, input, hooks, internal);
  })();
  closingSessions.set(sid, run);
  try {
    return { result: await run, waitedForInProgress };
  } finally {
    closingSessions.delete(sid);
  }
}

/** Open checklist items blocking a `done` close, with scan evidence when the plan carries it. */
function doneCloseBlockers(input: SessionInput, state: session.State): string | null {
  if ((input.status ?? "done") !== "done") return null;
  const items = state.plan?.items ?? [];
  if (!items.length) return null;
  // Read before constructing Checklist: its constructor re-syncs plan.checklist to event items only.
  // Items judged done by the last loop count as done even when their sentence verdict cannot be
  // recomputed from the plan alone; predicates must still pass now (via isDone below).
  const judgedDone = new Set(state.plan.checklist?.done ?? []);
  const checklist = new Checklist(state.plan);
  if (state.page) checklist.evaluate(state.page);
  const exempt = new Set(input.exempt_items ?? []);
  const open = items
    .filter((item: Item) => !judgedDone.has(item.id) && !checklist.isDone(item.id) && !exempt.has(item.id))
    .map((item: Item) => item.id);
  if (!open.length) return null;
  const scanEvidence = [
    state.plan.collected
      ? `collected seen=${state.plan.collected.seen ?? "?"} stopped=${state.plan.collected.stopped ?? "?"}`
      : null,
    state.plan.compared ? `compared stopped=${state.plan.compared.stopped ?? "?"}` : null,
  ]
    .filter(Boolean)
    .join("; ");
  return (
    `Cannot close as done with open checklist items: ${open.join(", ")}. ` +
    `Replan with browser_do, or close with exempt_items naming each item you excuse (with a reason).` +
    (scanEvidence ? ` Scan evidence: ${scanEvidence}.` : "")
  );
}

async function handleClose(
  input: SessionInput,
  hooks: Hooks,
  internal?: { shutdownFallback?: boolean },
): Promise<SessionResult> {
  if (!internal?.shutdownFallback && input.status !== undefined && !ALLOWED_CLOSE_STATUSES.has(input.status)) {
    throw new CliExit(
      `Invalid close status "${input.status}". Expected one of: done, blocked, budget, error, abandoned.`,
    );
  }
  const sid = useSession(input.session);
  if (!internal?.shutdownFallback) {
    const state = session.load(sid);
    const blockers = state ? doneCloseBlockers(input, state) : null;
    if (blockers) throw new CliExit(blockers);
  }
  const { result } = await closeSessionInternal(sid, input, hooks, internal);
  return result;
}

/**
 * MCP-exit fallback: close every still-open persistent session through the full close sequence
 * (verify with hooks resolved from `resolveHooks`, HAR stop, memory confirm, `run_end`, cleanup)
 * instead of silently dropping the browser. A session whose tabs all closed themselves (while
 * still connected) is recorded as `closed_by_page` without attempting verify.
 */
export async function closeOpenSessionsForShutdown(
  resolveHooks?: ShutdownCloseHooksResolver,
): Promise<{ waitedForInProgressClose: boolean; abortedInFlight: boolean }> {
  let waitedForInProgressClose = false;
  let abortedInFlight = false;
  const sids = [
    ...new Set([...liveSessionIds(), ...closingSessions.keys(), ...getPendingOpeningIds(), ...getActiveSessionOpIds()]),
  ];
  await Promise.allSettled(
    sids.map(async (sid) => {
      const opReport = await abortSessionForShutdown(sid);
      if (opReport.waitedForClosing) waitedForInProgressClose = true;
      if (opReport.abortedInFlight) abortedInFlight = true;

      const state = session.load(sid);
      if (!state) {
        const inProgress = closingSessions.get(sid);
        if (inProgress) {
          waitedForInProgressClose = true;
          await inProgress.catch(() => {});
        }
        await detachPersistentDriver(sid).catch(() => {});
        forgetAllPagesClosed(sid);
        return;
      }
      let resolved: { hooks?: Hooks; after?: () => Promise<void> | void } | undefined;
      try {
        resolved = resolveHooks ? await resolveHooks(sid, state) : undefined;
      } catch {
        resolved = undefined;
      }
      let closedByFallback = true;
      try {
        const { result, waitedForInProgress } = await closeSessionInternal(
          sid,
          { action: "close", session: sid },
          resolved?.hooks ?? {},
          { shutdownFallback: true },
        );
        if (waitedForInProgress) waitedForInProgressClose = true;
        if (result.status === "already_closed") {
          closedByFallback = false;
          await detachPersistentDriver(sid).catch(() => {});
          forgetAllPagesClosed(sid);
        }
      } catch {
        // The full close could not run (e.g. the browser is already gone or log failed): fall back to raw cleanup.
        try {
          const latest = session.load(sid);
          if (latest) {
            if (latest.har && typeof latest.har === "object") await stopHarRecorder(latest.har).catch(() => {});
            await detachPersistentDriver(sid).catch(() => {});
            await session.stopChrome(latest).catch(() => {});
            session.clear(sid);
          } else {
            await detachPersistentDriver(sid).catch(() => {});
          }
        } catch {
          // Nothing left to clean through the state file.
        }
        forgetAllPagesClosed(sid);
      } finally {
        if (closedByFallback) {
          await Promise.resolve(resolved?.after?.()).catch(() => {});
        }
      }
    }),
  );
  return { waitedForInProgressClose, abortedInFlight };
}

function handleProfileDelete(input: SessionInput): SessionResult {
  if (!input.name) throw new CliExit('`name` is required for action="profile_delete".');
  const folder = profileDir(resolveChromeHost(input.chrome ?? "auto"), input.name);
  if (!existsSync(folder)) throw new CliExit(`Profile not found: ${input.name}`);
  session.deleteProfile(folder);
  return { action: "profile_delete", note: `Deleted profile "${input.name}".` };
}

async function handleProfileLogin(input: SessionInput): Promise<SessionResult> {
  if (!input.name) throw new CliExit('`name` is required for action="profile_login".');
  let aborted = false;
  const controller = new AbortController();
  const unregisterAbort = registerInteractiveAbort(() => {
    aborted = true;
    controller.abort(new CliExit("Profile login aborted by MCP shutdown"));
  });
  let chromeState: session.State | null = null;
  try {
    chromeState = await deps.startChrome({
      headed: true,
      profile: input.name,
      engine: resolveEngine({ chrome: input.chrome, headed: true, profile: input.name }),
      signal: controller.signal,
    });
    if (aborted) throw new CliExit("Profile login aborted by MCP shutdown");
    if (input.url) {
      const { Browser: LocalBrowser } = await import("../browser/index.ts");
      const b = await LocalBrowser.open(input.url, { port: chromeState.port, rememberTab: false });
      await b.close().catch(() => {});
    }
    const deadline = Date.now() + 15 * 60_000;
    await session.waitUntilClosed(chromeState, () => aborted || Date.now() >= deadline, controller.signal);
    return {
      action: "profile_login",
      note: `Saved login profile "${input.name}". Reminder: signed-in pages operated with this profile are sent to Jev (TypeSafe API).`,
    };
  } finally {
    unregisterAbort();
    if (chromeState) await session.stopChrome(chromeState).catch(() => {});
  }
}

function handleAuthDelete(input: SessionInput): SessionResult {
  if (!input.name) throw new CliExit('`name` is required for action="auth_delete".');
  if (!authStore.remove(input.name)) throw new CliExit(`Saved login not found: ${input.name}`);
  return { action: "auth_delete", note: `Deleted saved login "${input.name}".` };
}

async function handleAuthSave(input: SessionInput): Promise<SessionResult> {
  if (!input.name) throw new CliExit('`name` is required for action="auth_save".');
  const state = requireActiveSession(input.session);
  const sid = session.id();
  const { driver, release } = await attachDriver(state, null, state.view, sid);
  try {
    authStore.save(input.name, await driver.storageState());
    const saved = authStore.load(input.name);
    return {
      action: "auth_save",
      note: `Saved login "${input.name}" (${authStore.summary(saved)}). Never print or commit ~/.webhand/state/auth files.`,
    };
  } finally {
    await release();
  }
}

const SESSION_HANDLERS: Record<
  SessionAction,
  (input: SessionInput, hooks: Hooks) => SessionResult | Promise<SessionResult>
> = {
  list: () => handleList(),
  close: handleClose,
  profile_list: (input) => ({
    action: "profile_list",
    profiles: listProfiles(resolveChromeHost(input.chrome ?? "auto")),
  }),
  profile_delete: handleProfileDelete,
  profile_login: handleProfileLogin,
  auth_list: () => ({ action: "auth_list", auths: authStore.names() }),
  auth_delete: handleAuthDelete,
  auth_save: handleAuthSave,
};

export async function executeSession(input: SessionInput, hooksOverride?: Hooks): Promise<SessionResult> {
  const handler = SESSION_HANDLERS[input.action];
  if (!handler) throw new CliExit(`Unknown session action: ${input.action}`);
  return await handler(input, getHooks(hooksOverride));
}
