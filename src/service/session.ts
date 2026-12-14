/**
 * `browser_session` / `webhand session`: session lifecycle, saved profiles, and saved logins (`auth`).
 */

import { existsSync } from "node:fs";
import * as agent from "../agent/index.ts";
import type { Browser } from "../browser/index.ts";
import { CliExit, deps, type Hooks } from "../commands/context.ts";
import { Recorder } from "../core/metrics.ts";
import { listProfiles, profileDir, resolveChromeHost } from "../engines/chrome.ts";
import { stopHarRecorder } from "../har/session.ts";
import * as authStore from "../storage/auth.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import * as session from "../storage/session.ts";
import {
  attachDriver,
  detachPersistentDriver,
  getHooks,
  requireActiveSession,
  resolveEngine,
  useSession,
} from "./runtime.ts";
import type { SessionInput, SessionResult } from "./types.ts";

export async function executeSession(input: SessionInput, hooksOverride?: Hooks): Promise<SessionResult> {
  const hooks = getHooks(hooksOverride);

  if (input.action === "list") {
    const sessions = session.active().map(([id, st]) => ({
      id,
      url: String(st.page?.url ?? st.start_url ?? ""),
      goal: String(st.plan?.goal ?? ""),
      attempt: Number(st.plan?.attempt ?? 1),
    }));
    return { action: "list", sessions };
  }

  if (input.action === "close") {
    const sid = useSession(input.session);
    const state = session.load();
    if (!state) {
      return { action: "close", session: sid, status: "already_closed", note: `No active session "${sid}".` };
    }
    const status = input.status ?? "done";
    const reason = input.reason ?? (status === "done" ? "Completed" : status);
    let verified: boolean | null = null;
    let evidence: unknown;

    if (hooks.verify && state.page) {
      const { driver, release } = await attachDriver(state, null, state.view);
      try {
        const raw = await hooks.verify(driver as unknown as Browser, state);
        if (raw && typeof raw === "object" && "success" in raw) {
          verified = raw.success as boolean | null;
          evidence = (raw as { evidence?: unknown }).evidence;
        } else if (typeof raw === "boolean") {
          verified = raw;
        }
      } catch (error) {
        verified = false;
        evidence = error instanceof Error ? error.message : String(error);
      } finally {
        await release();
      }
    }

    if (state.har && typeof state.har === "object") {
      await stopHarRecorder(state.har).catch(() => {});
    }

    if (status === "done" && memoryEnabled() && Array.isArray(state.history) && state.history.length > 0) {
      new SiteMemory(undefined, memoryUseEnabled()).confirm(state.history);
    }

    const recorder = new Recorder(state.log);
    try {
      recorder.event("run_end", {
        status,
        reason,
        attempts: state.plan?.attempt ?? 1,
        actions: agent.executed(state.history ?? []).length,
        decisions: state.decisions ?? 0,
        verified,
        ...(evidence !== undefined ? { evidence } : {}),
      });
    } finally {
      recorder.close();
    }

    await detachPersistentDriver(sid);
    await session.stopChrome(state).catch(() => {});
    session.clear();

    return {
      action: "close",
      session: sid,
      status,
      attempts: state.plan?.attempt ?? 1,
      log: state.log,
      ...(verified !== null ? { verified } : {}),
    };
  }

  if (input.action === "profile_list") {
    const host = resolveChromeHost(input.chrome ?? "auto");
    return { action: "profile_list", profiles: listProfiles(host) };
  }

  if (input.action === "profile_delete") {
    if (!input.name) throw new CliExit('`name` is required for action="profile_delete".');
    const host = resolveChromeHost(input.chrome ?? "auto");
    const folder = profileDir(host, input.name);
    if (!existsSync(folder)) throw new CliExit(`Profile not found: ${input.name}`);
    session.deleteProfile(folder);
    return { action: "profile_delete", note: `Deleted profile "${input.name}".` };
  }

  if (input.action === "profile_login") {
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

  if (input.action === "auth_list") {
    return { action: "auth_list", auths: authStore.names() };
  }

  if (input.action === "auth_delete") {
    if (!input.name) throw new CliExit('`name` is required for action="auth_delete".');
    const ok = authStore.remove(input.name);
    if (!ok) throw new CliExit(`Saved login not found: ${input.name}`);
    return { action: "auth_delete", note: `Deleted saved login "${input.name}".` };
  }

  if (input.action === "auth_save") {
    if (!input.name) throw new CliExit('`name` is required for action="auth_save".');
    const state = requireActiveSession(input.session);
    const { driver, release } = await attachDriver(state, null, state.view);
    try {
      const storage = await driver.storageState();
      authStore.save(input.name, storage);
      const saved = authStore.load(input.name);
      return {
        action: "auth_save",
        note: `Saved login "${input.name}" (${authStore.summary(saved)}). Never print or commit ~/.webhand/state/auth files.`,
      };
    } finally {
      await release();
    }
  }

  throw new CliExit(`Unknown session action: ${input.action}`);
}
