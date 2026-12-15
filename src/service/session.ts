/**
 * `browser_session` / `webhand session`: session lifecycle, saved profiles, and saved logins (`auth`).
 */

import { existsSync } from "node:fs";
import * as agent from "../agent/index.ts";
import { Browser } from "../browser/index.ts";
import { CliExit, deps, type Hooks } from "../commands/context.ts";
import { Recorder, safeUrl } from "../core/metrics.ts";
import { listProfiles, profileDir, resolveChromeHost } from "../engines/chrome.ts";
import { stopHarRecorder } from "../har/session.ts";
import * as authStore from "../storage/auth.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import * as session from "../storage/session.ts";
import {
  allPagesClosedFor,
  attachDriver,
  detachPersistentDriver,
  forgetAllPagesClosed,
  getHooks,
  liveDriverFor,
  liveSessionIds,
  requireActiveSession,
  resolveEngine,
  sessionArtifacts,
  useSession,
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
  state: session.State,
  hooks: Hooks,
): Promise<{ verified: boolean | null; evidence: unknown }> {
  if (!hooks.verify || !state.page) return { verified: null, evidence: undefined };
  const { driver, release } = await attachDriver(state, null, state.view);
  try {
    const raw = await hooks.verify(driver as unknown as Browser, state);
    if (raw && typeof raw === "object" && "success" in raw) {
      return { verified: raw.success as boolean | null, evidence: (raw as { evidence?: unknown }).evidence };
    }
    return { verified: typeof raw === "boolean" ? raw : null, evidence: undefined };
  } catch (error) {
    return { verified: false, evidence: error instanceof Error ? error.message : String(error) };
  } finally {
    await release();
  }
}

async function performClose(
  sid: string,
  input: SessionInput,
  hooks: Hooks,
  internal?: { shutdownFallback?: boolean },
): Promise<SessionResult> {
  session.use(sid);
  const state = session.load();
  if (!state) {
    forgetAllPagesClosed(sid);
    return { action: "close", session: sid, status: "already_closed", note: `No active session "${sid}".` };
  }
  const rawClosed = allPagesClosedFor(sid);
  const live = liveDriverFor(sid);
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
    : await runVerifyHook(state, hooks);

  const harResult =
    state.har && typeof state.har === "object" ? await stopHarRecorder(state.har).catch(() => null) : null;
  if (
    (status === "done" || verified === true) &&
    memoryEnabled() &&
    Array.isArray(state.history) &&
    state.history.length > 0
  ) {
    new SiteMemory(undefined, memoryUseEnabled()).confirm(state.history);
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

  const recorder = new Recorder(state.log);
  try {
    recorder.event("run_end", {
      status,
      reason,
      attempts: state.plan?.attempt ?? 1,
      actions: actionsCount,
      decisions: state.decisions ?? 0,
      verified,
      ...(harResult && !harResult.error ? { har_entries: harResult.entries } : {}),
      ...(runEvidence !== undefined ? { evidence: runEvidence } : {}),
    });
  } finally {
    recorder.close();
  }

  await detachPersistentDriver(sid);
  await session.stopChrome(state).catch(() => {});
  session.use(sid);
  session.clear();
  forgetAllPagesClosed(sid);

  return {
    action: "close",
    session: sid,
    status,
    attempts: state.plan?.attempt ?? 1,
    log: state.log,
    ...sessionArtifacts(state),
    ...(verified !== null && !hooks.hideVerified ? { verified } : {}),
  };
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
  const inProgress = closingSessions.get(sid);
  if (inProgress) {
    await inProgress.catch(() => {});
    if (!internal?.shutdownFallback || !session.load()) {
      return { action: "close", session: sid, status: "already_closed", note: `No active session "${sid}".` };
    }
  }
  const run = performClose(sid, input, hooks, internal);
  closingSessions.set(sid, run);
  try {
    return await run;
  } finally {
    closingSessions.delete(sid);
  }
}

/**
 * MCP-exit fallback: close every still-open persistent session through the full close sequence
 * (verify with hooks resolved from `resolveHooks`, HAR stop, memory confirm, `run_end`, cleanup)
 * instead of silently dropping the browser. A session whose tabs all closed themselves (while
 * still connected) is recorded as `closed_by_page` without attempting verify.
 */
export async function closeOpenSessionsForShutdown(resolveHooks?: ShutdownCloseHooksResolver): Promise<void> {
  for (const sid of liveSessionIds()) {
    session.use(sid);
    const state = session.load();
    if (!state) {
      await detachPersistentDriver(sid).catch(() => {});
      forgetAllPagesClosed(sid);
      continue;
    }
    let resolved: { hooks?: Hooks; after?: () => Promise<void> | void } | undefined;
    try {
      resolved = resolveHooks ? await resolveHooks(sid, state) : undefined;
    } catch {
      resolved = undefined;
    }
    let closedByFallback = false;
    try {
      const result = await handleClose({ action: "close", session: sid }, resolved?.hooks ?? {}, {
        shutdownFallback: true,
      });
      if (result.status === "already_closed") {
        await detachPersistentDriver(sid).catch(() => {});
        forgetAllPagesClosed(sid);
      } else {
        closedByFallback = true;
      }
    } catch {
      // The full close could not run (e.g. the browser is already gone): fall back to raw cleanup.
      if (state.har && typeof state.har === "object") await stopHarRecorder(state.har).catch(() => {});
      await detachPersistentDriver(sid).catch(() => {});
      try {
        session.use(sid);
        const latest = session.load();
        if (latest) {
          await session.stopChrome(latest).catch(() => {});
          session.clear();
          closedByFallback = true;
        }
      } catch {
        // Nothing left to clean through the state file.
      }
      forgetAllPagesClosed(sid);
    } finally {
      if (closedByFallback) {
        session.use(sid);
        await Promise.resolve(resolved?.after?.()).catch(() => {});
      }
    }
  }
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
  const chromeState = await deps.startChrome({
    headed: true,
    profile: input.name,
    engine: resolveEngine({ chrome: input.chrome, headed: true, profile: input.name }),
  });
  if (input.url) {
    const { Browser: LocalBrowser } = await import("../browser/index.ts");
    const b = await LocalBrowser.open(input.url, { port: chromeState.port, rememberTab: false });
    await b.close().catch(() => {});
  }
  const deadline = Date.now() + 15 * 60_000;
  await session.waitUntilClosed(chromeState, () => Date.now() >= deadline);
  await session.stopChrome(chromeState).catch(() => {});
  return {
    action: "profile_login",
    note: `Saved login profile "${input.name}". Reminder: signed-in pages operated with this profile are sent to Jev (TypeSafe API).`,
  };
}

function handleAuthDelete(input: SessionInput): SessionResult {
  if (!input.name) throw new CliExit('`name` is required for action="auth_delete".');
  if (!authStore.remove(input.name)) throw new CliExit(`Saved login not found: ${input.name}`);
  return { action: "auth_delete", note: `Deleted saved login "${input.name}".` };
}

async function handleAuthSave(input: SessionInput): Promise<SessionResult> {
  if (!input.name) throw new CliExit('`name` is required for action="auth_save".');
  const state = requireActiveSession(input.session);
  const { driver, release } = await attachDriver(state, null, state.view);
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
