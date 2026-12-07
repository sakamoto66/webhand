/** Unit tests for PendingTracker: request filtering, page isolation, detach safety, idle waiting, and ignoreCurrent. */

import { EventEmitter } from "node:events";
import type { BrowserContext, Page as PlaywrightPage, Request } from "playwright-core";
import { describe, expect, test, vi } from "vitest";
import { PendingTracker } from "../src/browser/pending.ts";

function fakeContext() {
  return new EventEmitter() as unknown as BrowserContext & EventEmitter;
}

function fakePage(id: string) {
  return { id } as unknown as PlaywrightPage;
}

function fakeRequest(
  resourceType: string,
  page: PlaywrightPage | (() => PlaywrightPage),
  finishPage?: PlaywrightPage | (() => PlaywrightPage),
) {
  let calls = 0;
  return {
    resourceType: () => resourceType,
    frame: () => ({
      page: () => {
        calls++;
        const source = calls > 1 && finishPage !== undefined ? finishPage : page;
        return typeof source === "function" ? source() : source;
      },
    }),
  } as unknown as Request;
}

describe("PendingTracker", () => {
  test("tracks only xhr and fetch requests and ignores other resource types", () => {
    const ctx = fakeContext();
    const page = fakePage("p1");
    const tracker = new PendingTracker();
    tracker.watch(ctx);

    for (const type of ["document", "stylesheet", "image", "script", "websocket", "ping", "font", "other"]) {
      ctx.emit("request", fakeRequest(type, page));
    }
    expect(tracker.count(page)).toBe(0);

    const xhr = fakeRequest("xhr", page);
    const fetchReq = fakeRequest("fetch", page);
    ctx.emit("request", xhr);
    ctx.emit("request", fetchReq);
    expect(tracker.count(page)).toBe(2);

    ctx.emit("requestfinished", xhr);
    expect(tracker.count(page)).toBe(1);
    ctx.emit("requestfailed", fetchReq);
    expect(tracker.count(page)).toBe(0);
  });

  test("isolates in-flight requests per page", () => {
    const ctx = fakeContext();
    const p1 = fakePage("p1");
    const p2 = fakePage("p2");
    const tracker = new PendingTracker();
    tracker.watch(ctx);

    const r1 = fakeRequest("fetch", p1);
    const r2 = fakeRequest("xhr", p2);
    ctx.emit("request", r1);
    ctx.emit("request", r2);

    expect(tracker.count(p1)).toBe(1);
    expect(tracker.count(p2)).toBe(1);

    ctx.emit("requestfinished", r1);
    expect(tracker.count(p1)).toBe(0);
    expect(tracker.count(p2)).toBe(1);
  });

  test("safely handles detached frames throwing on request.frame().page()", () => {
    const ctx = fakeContext();
    const page = fakePage("p1");
    const tracker = new PendingTracker();
    tracker.watch(ctx);

    // Detached already when request starts: ignored safely without throwing.
    const detachedStart = fakeRequest("fetch", () => {
      throw new Error("Frame detached");
    });
    expect(() => ctx.emit("request", detachedStart)).not.toThrow();
    expect(tracker.count(page)).toBe(0);

    // Detached when request finishes: still removed using cached Request -> Page map.
    const detachedFinish = fakeRequest("xhr", page, () => {
      throw new Error("Frame detached");
    });
    ctx.emit("request", detachedFinish);
    expect(tracker.count(page)).toBe(1);
    expect(() => ctx.emit("requestfinished", detachedFinish)).not.toThrow();
    expect(tracker.count(page)).toBe(0);

    // Finish event for an unknown detached request does not throw.
    expect(() => ctx.emit("requestfailed", detachedStart)).not.toThrow();
  });

  test("waitUntilIdle resolves immediately when count is 0", async () => {
    const ctx = fakeContext();
    const page = fakePage("p1");
    const tracker = new PendingTracker();
    tracker.watch(ctx);

    const started = performance.now();
    const idle = await tracker.waitUntilIdle(page, started + 1000);
    expect(idle).toBe(true);
    expect(performance.now() - started).toBeLessThan(50);
  });

  test("waitUntilIdle waits until in-flight requests finish before deadline", async () => {
    vi.useFakeTimers();
    try {
      const ctx = fakeContext();
      const page = fakePage("p1");
      const tracker = new PendingTracker();
      tracker.watch(ctx);

      const req = fakeRequest("fetch", page);
      ctx.emit("request", req);

      let settled: boolean | null = null;
      const promise = tracker.waitUntilIdle(page, performance.now() + 500).then((v) => {
        settled = v;
        return v;
      });

      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toBeNull();

      ctx.emit("requestfinished", req);
      await expect(promise).resolves.toBe(true);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test("waitUntilIdle returns false when deadline expires with pending requests", async () => {
    vi.useFakeTimers();
    try {
      const ctx = fakeContext();
      const page = fakePage("p1");
      const tracker = new PendingTracker();
      tracker.watch(ctx);

      ctx.emit("request", fakeRequest("xhr", page));

      const promise = tracker.waitUntilIdle(page, performance.now() + 200);
      await vi.advanceTimersByTimeAsync(200);
      await expect(promise).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("ignoreCurrent excludes existing requests while still tracking new ones", async () => {
    const ctx = fakeContext();
    const page = fakePage("p1");
    const tracker = new PendingTracker();
    tracker.watch(ctx);

    const longPoll = fakeRequest("fetch", page);
    ctx.emit("request", longPoll);
    expect(tracker.count(page)).toBe(1);

    tracker.ignoreCurrent(page);
    expect(tracker.count(page)).toBe(0);
    await expect(tracker.waitUntilIdle(page, performance.now() + 100)).resolves.toBe(true);

    const nextReq = fakeRequest("xhr", page);
    ctx.emit("request", nextReq);
    expect(tracker.count(page)).toBe(1);

    ctx.emit("requestfinished", longPoll);
    expect(tracker.count(page)).toBe(1);

    ctx.emit("requestfinished", nextReq);
    expect(tracker.count(page)).toBe(0);
  });
});
