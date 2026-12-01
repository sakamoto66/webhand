/** A research task is served over HTTP automatically and the server stops at finish, on real Chrome. */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { downResearchWeb } from "../../research/web.ts";
import { OK } from "../../src/commands/context.ts";
import * as session from "../../src/storage/session.ts";
import { ROOT, research } from "../helpers.ts";
import { isolate } from "../jev.ts";

let cleanup: () => Promise<void>;

beforeEach(() => {
  ({ cleanup } = isolate());
  vi.stubEnv("WEBHAND_RESEARCH_WEB", "1");
});

afterEach(async () => {
  await cleanup();
  await downResearchWeb(ROOT);
});

test("start --task serves the fixture over HTTP and finish stops the automatic server", async () => {
  const started = await research("start", "--task", "hotel_filter", "--chrome", "linux");
  expect(started.code).toBe(OK);
  const state = session.load();
  if (!state) throw new Error("start did not save a session");
  expect(state.page.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/tasks\/fixtures\/hotel\.html/);
  expect(started.out).toContain("RESEARCH_WEB: http://127.0.0.1:");
  expect((await fetch(state.page.url)).ok).toBe(true);
  const index = await (await fetch(new URL("/", state.page.url))).text();
  expect(index).toContain('href="/tasks/fixtures/hotel.html"');

  expect((await research("finish", "--status", "abandoned")).code).toBe(OK);
  expect(session.load()).toBeNull();
  expect(existsSync(join(ROOT, "runs", "research-web", "server.json"))).toBe(false);
});
