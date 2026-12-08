import { afterEach, expect, test, vi } from "vitest";
import type { Actor } from "../src/agent/outcomes.ts";
import type { Page } from "../src/core/types.ts";
import { MAX_SCROLL_READ_CHARS, scrollRead } from "../src/scans/scroll-read.ts";

class ScrollPage implements Actor {
  y = 0;
  readonly startY: number;
  readonly height = 2000;
  readonly viewport = 500;
  readonly actions: Page[] = [];
  readonly texts: string[];

  constructor(startY = 0, texts = Array.from({ length: 5 }, (_, i) => `screen-${i + 1}`)) {
    this.startY = startY;
    this.y = startY;
    this.texts = texts;
  }

  async observe(): Promise<Page> {
    const index = Math.min(4, Math.floor(this.y / 350));
    return {
      url: "https://example.test/handbook",
      title: "Handbook",
      text: this.texts[index],
      h: this.viewport,
      scroll: { y: this.y, height: this.height },
      actions: [],
    };
  }

  async fresh(): Promise<boolean> {
    return true;
  }

  async act(action: Page): Promise<void> {
    this.actions.push(action);
    this.y = Math.max(0, Math.min(this.height - this.viewport, this.y + Number(action.delta ?? 0)));
  }
}

afterEach(() => {
  vi.useRealTimers();
});

test("scrollRead captures successive screens, reaches the document bottom, and restores the starting position", async () => {
  vi.useFakeTimers();
  const browser = new ScrollPage(150);
  const pending = scrollRead(browser);
  await vi.runAllTimersAsync();
  const result = await pending;

  expect(result.stopped).toBe("bottom");
  expect(result.rounds).toBeGreaterThan(0);
  expect(result.screens.map((screen) => screen.text)).toEqual([
    "screen-1",
    "screen-2",
    "screen-3",
    "screen-4",
    "screen-5",
  ]);
  expect(result.page.scroll.y).toBe(150);
  expect(result.restored).toBe(true);
  expect(browser.actions.every((action) => action.kind === "scroll")).toBe(true);
});

test("scrollRead stops and reports partial text when the output limit is reached", async () => {
  const browser = new ScrollPage();
  const result = await scrollRead(browser, { maxChars: 8 });

  expect(result.stopped).toBe("text_limit");
  expect(result.screens).toHaveLength(1);
  expect(result.chars).toBe(8);
  expect(result.page.scroll.y).toBe(0);
  expect(result.restored).toBe(true);
});

test("scrollRead returns matching screens and their neighbors while scanning to the bottom", async () => {
  vi.useFakeTimers();
  const browser = new ScrollPage(0, ["screen-1", "screen-2", "Final Audit Verification", "screen-4", "screen-5"]);
  const pending = scrollRead(browser, { contains: "final audit verification" });
  await vi.runAllTimersAsync();
  const result = await pending;

  expect(result.stopped).toBe("bottom");
  expect(result.screens.map((screen) => screen.text)).toEqual(["screen-2", "Final Audit Verification", "screen-4"]);
  expect(result.page.scroll.y).toBe(0);
  expect(result.restored).toBe(true);
});

test("scrollRead is bounded by the configured scroll limit", async () => {
  const browser = new ScrollPage();
  const result = await scrollRead(browser, { maxScrolls: 1 });

  expect(result.stopped).toBe("limit");
  expect(result.rounds).toBe(1);
  expect(result.page.scroll.y).toBe(0);
  expect(result.restored).toBe(true);
});

test("scrollRead rejects limits above its hard caps", async () => {
  const browser = new ScrollPage();
  await expect(scrollRead(browser, { maxScrolls: 101 })).rejects.toThrow("maxScrolls");
  await expect(scrollRead(browser, { maxChars: MAX_SCROLL_READ_CHARS + 1 })).rejects.toThrow("maxChars");
});
