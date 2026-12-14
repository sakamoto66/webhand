/**
 * `browser_inspect` / `webhand inspect`: Claude in Chrome-style tabs, console, network, findings, and downloads.
 */

import { Browser } from "../browser/index.ts";
import { CliExit, FINDINGS, OK } from "../commands/context.ts";
import { Recorder } from "../core/metrics.ts";
import { resolve as resolveDomAction } from "../policies/base.ts";
import * as session from "../storage/session.ts";
import { attachDriver, recordFindings, requireActiveSession } from "./runtime.ts";
import type { InspectInput, InspectResult } from "./types.ts";

export async function executeInspect(input: InspectInput): Promise<InspectResult> {
  const state = requireActiveSession(input.session);
  const sid = session.id();
  const { driver, release } = await attachDriver(state, null, state.view);

  try {
    if (input.what === "tabs") {
      const action = input.tab_action ?? "list";
      if (driver instanceof Browser) {
        if (action === "new") {
          await driver.openTab(input.url);
          state.page = await driver.observe();
          session.save(state);
        } else if (action === "close") {
          const closed = await driver.closeTab(input.tab_index);
          if (!closed) throw new CliExit("Cannot close tab (only one tab open or invalid tab_index).");
          state.page = await driver.observe();
          session.save(state);
        } else if (action === "switch") {
          if (!input.tab_index || input.tab_index < 1) {
            throw new CliExit('`tab_index` (1-based) is required for tab_action="switch".');
          }
          const page = await driver.observe();
          const decision = resolveDomAction(page, `TAB_${input.tab_index}`, null);
          if (decision.action) await driver.act(decision.action, page);
          state.page = await driver.observe();
          session.save(state);
        }
        return {
          session: sid,
          what: "tabs",
          tabs: await driver.listTabs(),
          exit_code: OK,
        };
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

    if (input.what === "console") {
      if (!(driver instanceof Browser)) {
        return {
          session: sid,
          what: "console",
          console: [],
          note: "Console inspection is only available on local Chromium/Chrome sessions.",
          exit_code: OK,
        };
      }
      return {
        session: sid,
        what: "console",
        console: driver.getConsoleMessages(input.filter),
        exit_code: OK,
      };
    }

    if (input.what === "network") {
      if (!(driver instanceof Browser)) {
        return {
          session: sid,
          what: "network",
          network: [],
          note: "Network inspection is only available on local Chromium/Chrome sessions.",
          exit_code: OK,
        };
      }
      return {
        session: sid,
        what: "network",
        network: driver.getNetworkRequests(input.filter),
        exit_code: OK,
      };
    }

    if (input.what === "findings") {
      const recorder = new Recorder(state.log);
      try {
        recordFindings(state, driver, recorder);
      } finally {
        recorder.close();
      }
      session.save(state);
      const findings = state.explore?.findings ?? [];
      return {
        session: sid,
        what: "findings",
        findings,
        exit_code: findings.length > 0 ? FINDINGS : OK,
      };
    }

    if (input.what === "downloads") {
      const downloads = driver instanceof Browser ? driver.takeDownloads() : [];
      return { session: sid, what: "downloads", downloads, exit_code: OK };
    }

    throw new CliExit(`Unknown inspect target: ${input.what}`);
  } finally {
    await release();
  }
}
