/**
 * `browser_inspect` / `wiz-browser inspect`: inspect and manage tabs, console, network, findings, and downloads.
 */

import { Browser } from "../browser/index.ts";
import { CliExit, FINDINGS, OK } from "../commands/context.ts";
import { Recorder } from "../core/metrics.ts";
import type { Driver } from "../ipc/remote.ts";
import { resolve as resolveDomAction } from "../policies/base.ts";
import * as session from "../storage/session.ts";
import {
  attachDriver,
  canWriteRecorder,
  forgetAllPagesClosed,
  recordFindings,
  requireActiveSession,
  runSessionOp,
  saveActiveSession,
  throwIfOpAborted,
} from "./runtime.ts";
import type { InspectInput, InspectResult, InspectWhat } from "./types.ts";

interface InspectContext {
  state: session.State;
  sid: string;
  driver: Driver;
  input: InspectInput;
  signal: AbortSignal;
}

async function applyLocalTabAction(
  state: session.State,
  sid: string,
  driver: Browser,
  input: InspectInput,
): Promise<void> {
  const action = input.tab_action ?? "list";
  if (action === "list") return;
  if (action === "new") {
    await driver.openTab(input.url);
    forgetAllPagesClosed(sid);
  } else if (action === "close") {
    const closed = await driver.closeTab(input.tab_index);
    if (!closed) throw new CliExit("Cannot close tab (only one tab open or invalid tab_index).");
  } else if (action === "switch") {
    if (!input.tab_index || input.tab_index < 1) {
      throw new CliExit('`tab_index` (1-based) is required for tab_action="switch".');
    }
    const page = await driver.observe();
    const decision = resolveDomAction(page, `TAB_${input.tab_index}`, null);
    if (decision.action) await driver.act(decision.action, page);
  }
  state.page = await driver.observe();
  saveActiveSession(sid, state);
}

async function inspectTabs({ state, sid, driver, input }: InspectContext): Promise<InspectResult> {
  if (driver instanceof Browser) {
    await applyLocalTabAction(state, sid, driver, input);
    return { session: sid, what: "tabs", tabs: await driver.listTabs(), exit_code: OK };
  }
  const page = await driver.observe();
  const tabs = Array.isArray(page.tabs)
    ? page.tabs.map((t: { index?: number; active?: boolean; url?: string; title?: string }, i: number) => ({
        index: t.index ?? i + 1,
        active: Boolean(t.active),
        url: String(t.url ?? ""),
        title: String(t.title ?? ""),
      }))
    : [{ index: 1, active: true, url: String(page.url ?? ""), title: String(page.title ?? "") }];
  return { session: sid, what: "tabs", tabs, exit_code: OK };
}

function inspectLocalStream(
  ctx: InspectContext,
  what: "console" | "network",
  label: string,
  read: (b: Browser) => unknown[],
): InspectResult {
  if (!(ctx.driver instanceof Browser)) {
    return {
      session: ctx.sid,
      what,
      [what]: [],
      note: `${label} inspection is only available on local Chromium/Chrome sessions.`,
      exit_code: OK,
    };
  }
  return { session: ctx.sid, what, [what]: read(ctx.driver), exit_code: OK };
}

function inspectFindings({ state, sid, driver, signal }: InspectContext): InspectResult {
  throwIfOpAborted(signal);
  const recorder = new Recorder(state.log, canWriteRecorder(signal, sid));
  try {
    recordFindings(state, driver, recorder);
  } finally {
    recorder.close();
  }
  saveActiveSession(sid, state);
  const findings = state.explore?.findings ?? [];
  return { session: sid, what: "findings", findings, exit_code: findings.length > 0 ? FINDINGS : OK };
}

const INSPECT_HANDLERS: Record<InspectWhat, (ctx: InspectContext) => InspectResult | Promise<InspectResult>> = {
  tabs: inspectTabs,
  console: (ctx) => inspectLocalStream(ctx, "console", "Console", (b) => b.getConsoleMessages(ctx.input.filter)),
  network: (ctx) => inspectLocalStream(ctx, "network", "Network", (b) => b.getNetworkRequests(ctx.input.filter)),
  findings: inspectFindings,
  downloads: ({ sid, driver }) => ({
    session: sid,
    what: "downloads",
    downloads: driver instanceof Browser ? driver.takeDownloads() : [],
    exit_code: OK,
  }),
};

export async function executeInspect(input: InspectInput): Promise<InspectResult> {
  const state = requireActiveSession(input.session);
  const sid = session.id();
  const handler = INSPECT_HANDLERS[input.what];
  if (!handler) throw new CliExit(`Unknown inspect target: ${input.what}`);
  return await runSessionOp(sid, async ({ signal }) => {
    const { driver, release } = await attachDriver(state, null, state.view, sid);
    try {
      throwIfOpAborted(signal);
      return await handler({ state, sid, driver, input, signal });
    } finally {
      await release();
    }
  });
}
