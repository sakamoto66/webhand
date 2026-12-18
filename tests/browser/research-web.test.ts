/** A research task is served over HTTP automatically and the server stops at finish, on real Chrome. */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { downResearchWeb } from "../../research/web.ts";
import { OK } from "../../src/commands/context.ts";
import * as session from "../../src/storage/session.ts";
import { processGone, ROOT, research } from "../helpers.ts";
import { isolate, ScriptedJev } from "../jev.ts";

let cleanup: () => Promise<void>;

beforeEach(() => {
  ({ cleanup } = isolate());
  vi.stubEnv("WIZ_BROWSER_RESEARCH_WEB", "1");
});

afterEach(async () => {
  await cleanup();
  await downResearchWeb(ROOT);
});

test("do --task serves the fixture over HTTP and session close stops the automatic server", async () => {
  ScriptedJev.moves = [["DONE", null, null]];
  const started = await research("do", "--task", "hotel_filter");
  expect(started.code).toBe(OK);
  const state = session.load();
  if (!state) throw new Error("do did not save a session");
  expect(state.page.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/tasks\/fixtures\/hotel\.html/);
  expect(started.out).toContain("RESEARCH_WEB: http://127.0.0.1:");
  expect((await fetch(state.page.url)).ok).toBe(true);
  const index = await (await fetch(new URL("/", state.page.url))).text();
  expect(index).toContain('href="/tasks/fixtures/hotel.html"');

  const server = join(ROOT, "runs", "research-web", "server.json");
  const { pid } = JSON.parse(readFileSync(server, "utf8"));

  expect((await research("session", "close", "--status", "abandoned")).code).toBe(OK);
  await processGone(pid);
  expect(session.load()).toBeNull();
  expect(existsSync(server)).toBe(false);
});
