/** Page self-close (`remainingTabs` tracking, intentional `closeTab` exclusion) and Chrome crash handling. */

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Browser, type PageClosedInfo } from "../../src/browser/index.ts";
import {
  closeAllPersistentSessions,
  closeOpenSessionsForShutdown,
  enablePersistentMode,
  executeDo,
} from "../../src/service/index.ts";
import { liveDriverFor } from "../../src/service/runtime.ts";
import * as session from "../../src/storage/session.ts";
import { processGone, readEvents } from "../helpers.ts";
import { isolate, ScriptedJev } from "../jev.ts";

let cleanup: () => Promise<void>;

beforeEach(() => {
  ({ cleanup } = isolate());
});

afterEach(async () => {
  enablePersistentMode(false);
  await closeAllPersistentSessions();
  await cleanup();
});

test("onPageClosed reports remainingTabs on self-close and ignores Browser.closeTab and Browser.close", async () => {
  const closed: PageClosedInfo[] = [];
  const browser = await Browser.open("data:text/html,<title>main</title>hi", {
    onPageClosed: (info) => closed.push(info),
  });
  try {
    // Intentional Browser.closeTab() must not fire onPageClosed.
    await browser.openTab("data:text/html,<title>tab2</title>two");
    expect(await browser.closeTab()).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(closed).toEqual([]);

    // Unexpected/page-initiated close while main tab remains reports remainingTabs = 1.
    const popup = await browser.context.newPage();
    await popup.goto("data:text/html,<title>popup</title>pop");
    await popup.close();
    await vi.waitFor(() =>
      expect(closed).toEqual([{ url: "data:text/html,<title>popup</title>pop", remainingTabs: 1 }]),
    );
  } finally {
    await browser.close();
  }
  expect(closed).toHaveLength(1);
});

test("sole tab closing itself in a persistent session logs page_closed (remaining_tabs: 0) and records closed_by_page without calling verify()", async () => {
  enablePersistentMode(true);
  ScriptedJev.moves = [["DONE", null, null]];
  const res = await executeDo({
    session: "sole-close",
    url: "data:text/html,<title>Sole</title><p>Ready</p>",
    goal: "Check page",
  });
  expect(res.status).toBe("done");

  session.use("sole-close");
  const state = session.load();
  expect(state).not.toBeNull();
  const driver = liveDriverFor("sole-close") as Browser;
  await driver.page.close();

  await vi.waitFor(() => {
    const events = readEvents(res.log as string);
    expect(events.some((e) => e.type === "page_closed" && e.remaining_tabs === 0)).toBe(true);
  });

  let verifyCalls = 0;
  await closeOpenSessionsForShutdown(async () => ({
    hooks: {
      verify: async () => {
        verifyCalls++;
        return { success: true, evidence: {} };
      },
    },
  }));

  expect(verifyCalls).toBe(0);
  expect(session.load()).toBeNull();
  if (typeof state?.pid === "number") await processGone(state.pid);
  const end = readEvents(res.log as string).find((e) => e.type === "run_end");
  expect(end?.status).toBe("closed_by_page");
  expect(end?.reason).toBe("Page closed itself");
  expect(end?.verified).toBe(null);
  expect(end?.evidence).toEqual({
    page_closed: true,
    page_closed_url: "data:text/html,<title>Sole</title><p>Ready</p>",
    snapshot_url: "data:text/html,<title>Sole</title><p>Ready</p>",
    snapshot_title: "Sole",
    snapshot_step: 0,
  });
});

test("external Chrome SIGKILL marks disconnectedUnexpectedly and records shutdown instead of closed_by_page", async () => {
  enablePersistentMode(true);
  ScriptedJev.moves = [["DONE", null, null]];
  const res = await executeDo({
    session: "killed-chrome",
    url: "data:text/html,<title>Killed</title><p>Ready</p>",
    goal: "Check page",
  });

  session.use("killed-chrome");
  const state = session.load();
  expect(typeof state?.pid).toBe("number");
  const driver = liveDriverFor("killed-chrome") as Browser;

  process.kill(-(state?.pid as number), "SIGKILL");
  await processGone(state?.pid as number);
  await vi.waitFor(() => expect(driver.disconnectedUnexpectedly()).toBe(true));

  await closeOpenSessionsForShutdown();
  expect(session.load()).toBeNull();
  const end = readEvents(res.log as string).find((e) => e.type === "run_end");
  expect(end?.status).toBe("shutdown");
  expect(end?.reason).toBe("MCP exited without session close");
  expect(end?.verified).toBe(null);
});
