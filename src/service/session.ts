/**
 * `browser_session` / `webhand session`: session lifecycle, saved profiles, and saved logins (`auth`).
 */

import { existsSync } from "node:fs";
import * as agent from "../agent/index.ts";
import type { Browser } from "../browser/index.ts";
import { CliExit, deps, type Hooks } from "../commands/context.ts";
import { Recorder, safeUrl } from "../core/metrics.ts";
import { listProfiles, profileDir, resolveChromeHost } from "../engines/chrome.ts";
import { stopHarRecorder } from "../har/session.ts";
import * as authStore from "../storage/auth.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import * as session from "../storage/session.ts";
import {
  attachDriver,
  detachPersistentDriver,
  forgetPageClosed,
  forgetSessionHooks,
  getHooks,
  liveSessionIds,
  pageClosedFor,
  requireActiveSession,
  resolveEngine,
  sessionArtifacts,
  sessionHooksFor,
  useSession,
} from "./runtime.ts";
import type { SessionAction, SessionInput, SessionResult } from "./types.ts";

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

async function handleClose(input: SessionInput, hooks: Hooks): Promise<SessionResult> {
  const sid = useSession(input.session);
  const state = session.load();
  if (!state) {
    return { action: "close", session: sid, status: "already_closed", note: `No active session "${sid}".` };
  }
  const closedInfo = pageClosedFor(sid);
  const status = input.status === "shutdown" && closedInfo ? "closed_by_page" : (input.status ?? "done");
  const reason =
    input.reason ??
    (status === "done"
      ? "Completed"
      : status === "closed_by_page"
        ? "Page closed itself"
        : status === "shutdown"
          ? "MCP exited without session close"
          : status);
  // A page that closed itself leaves nothing for verify() to read: record the fact, do not attempt it.
  const { verified, evidence } =
    status === "closed_by_page" ? { verified: null, evidence: undefined } : await runVerifyHook(state, hooks);

  if (state.har && typeof state.har === "object") await stopHarRecorder(state.har).catch(() => {});
  if (
    (status === "done" || verified === true) &&
    memoryEnabled() &&
    Array.isArray(state.history) &&
    state.history.length > 0
  ) {
    new SiteMemory(undefined, memoryUseEnabled()).confirm(state.history);
  }

  const runEvidence = closedInfo
    ? {
        ...(evidence !== undefined ? { verify: evidence } : {}),
        page_closed: true,
        pageClosedUrl: safeUrl(closedInfo.url),
        snapshotUrl: safeUrl(state.page?.url),
        snapshotTitle: state.page?.title ?? null,
      }
    : evidence;

  const recorder = new Recorder(state.log);
  try {
    recorder.event("run_end", {
      status,
      reason,
      attempts: state.plan?.attempt ?? 1,
      actions: agent.executed(state.history ?? []).length,
      decisions: state.decisions ?? 0,
      verified,
      ...(runEvidence !== undefined ? { evidence: runEvidence } : {}),
    });
  } finally {
    recorder.close();
  }

  await detachPersistentDriver(sid);
  await session.stopChrome(state).catch(() => {});
  session.clear();
  forgetSessionHooks(sid);
  forgetPageClosed(sid);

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

/**
 * MCP-exit fallback: close every still-open persistent session through the full close sequence
 * (verify with the hooks captured at `browser_do`, HAR stop, memory confirm, `run_end`, cleanup)
 * instead of silently dropping the browser. A session whose page closed itself is recorded as
 * `closed_by_page`; verify is not attempted beyond what `handleClose` already does on a dead page.
 */
export async function closeOpenSessionsForShutdown(): Promise<void> {
  for (const sid of liveSessionIds()) {
    const closedInfo = pageClosedFor(sid);
    try {
      const result = await handleClose(
        {
          action: "close",
          session: sid,
          status: closedInfo ? "closed_by_page" : "shutdown",
          reason: closedInfo ? "Page closed itself" : "MCP exited without session close",
        },
        sessionHooksFor(sid) ?? {},
      );
      if (result.status === "already_closed") await detachPersistentDriver(sid).catch(() => {});
    } catch {
      // The full close could not run (e.g. the browser is already gone): fall back to raw cleanup.
      await detachPersistentDriver(sid).catch(() => {});
      try {
        session.use(sid);
        const state = session.load();
        if (state) await session.stopChrome(state).catch(() => {});
        session.clear();
      } catch {
        // Nothing left to clean through the state file.
      }
      forgetSessionHooks(sid);
      forgetPageClosed(sid);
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
