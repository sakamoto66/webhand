/**
 * Read text that only becomes visible as the main document scrolls, without asking Jev to choose each scroll.
 * The scan is bounded, does not click or type, and restores the starting scroll position.
 */

import type { Actor } from "../agent/outcomes.ts";
import type { Page } from "../core/types.ts";
import { MAX_SCROLLS, type ScanStop, scanList, scroll } from "./list-scanner.ts";

export const MAX_SCROLL_READ_CHARS = 40_000;

interface ReadScreen {
  number: number;
  y: number;
  text: string;
}

export interface ScrollReadResult {
  screens: ReadScreen[];
  chars: number;
  rounds: number;
  stopped: ScanStop;
  page: Page;
  startY: number;
  restored: boolean;
}

export async function scrollRead(
  browser: Actor,
  options: { maxScrolls?: number; maxChars?: number; contains?: string } = {},
): Promise<ScrollReadResult> {
  const maxScrolls = options.maxScrolls ?? MAX_SCROLLS;
  const maxChars = options.maxChars ?? MAX_SCROLL_READ_CHARS;
  const contains = options.contains?.trim().toLowerCase() ?? "";
  if (!Number.isInteger(maxScrolls) || maxScrolls < 1 || maxScrolls > MAX_SCROLLS) {
    throw new RangeError(`maxScrolls must be between 1 and ${MAX_SCROLLS}`);
  }
  if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > MAX_SCROLL_READ_CHARS) {
    throw new RangeError(`maxChars must be between 1 and ${MAX_SCROLL_READ_CHARS}`);
  }
  if (options.contains !== undefined && !contains) throw new RangeError("contains must not be empty");

  const screens: ReadScreen[] = [];
  const included = new Set<number>();
  let chars = 0;
  let previous: ReadScreen | null = null;
  let includeNext = false;
  const addScreen = (screen: ReadScreen): boolean => {
    if (included.has(screen.number)) return true;
    const remaining = maxChars - chars;
    if (remaining <= 0) return false;
    const text = screen.text.slice(0, remaining);
    if (text) {
      screens.push({ ...screen, text });
      included.add(screen.number);
      chars += text.length;
    }
    return text.length === screen.text.length;
  };
  const scan = await scanList(browser, maxScrolls, async (page, round) => {
    const text = String(page.text ?? "").trim();
    const screen = { number: round + 1, y: Math.round(page.scroll?.y ?? 0), text };
    if (!contains) {
      previous = screen;
      return addScreen(screen);
    }
    const matched = text.toLowerCase().includes(contains);
    if (matched && previous && !addScreen(previous)) return false;
    if ((matched || includeNext) && !addScreen(screen)) return false;
    previous = screen;
    includeNext = matched;
    return true;
  });

  let page = scan.page;
  const targetY = page.url === scan.startUrl ? scan.startY : 0;
  let restored = page.scroll.y === targetY;
  if (!restored) {
    await browser.act(scroll(targetY - page.scroll.y), page);
    page = await browser.observe();
    restored = page.url === scan.startUrl && Math.abs(page.scroll.y - targetY) <= 1;
  }

  return {
    screens,
    chars,
    rounds: scan.rounds,
    stopped: scan.stopped,
    page,
    startY: scan.startY,
    restored,
  };
}
