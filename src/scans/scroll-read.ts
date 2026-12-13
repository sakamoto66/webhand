/**
 * Read text that only becomes visible as the main document scrolls, without asking Jev to choose each scroll.
 * The scan is bounded, does not click or type, and restores the starting scroll position.
 */

import type { Actor } from "../agent/outcomes.ts";
import type { Page, TextLine } from "../core/types.ts";
import { MAX_SCROLLS, type ScanStop, scanList, scroll } from "./list-scanner.ts";

export const MAX_SCROLL_READ_CHARS = 40_000;

interface ReadScreen {
  number: number;
  y: number;
  text: string;
}

type Screen = ReadScreen & { lines: TextLine[] | null };

/**
 * A screen's text without what `seen` already holds. Consecutive screens overlap and a fixed header or menu is on
 * every one, so a line is the same line by its text node, never by its words alone: equal rows stay.
 */
function unseenText(screen: Screen, seen: Set<string>): string {
  if (!screen.lines) return screen.text;
  const kept: string[] = [];
  let heading: string | null = null;
  for (const [id, value] of screen.lines) {
    if (!id) {
      heading = value;
      continue;
    }
    const key = `${id}\n${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (heading !== null) kept.push(heading);
    heading = null;
    kept.push(value);
  }
  // Frame text is appended to the page text in blocks, which carry no node ids.
  for (const block of screen.text.split(/(?:^|\n)(?=\[frame \d+\] )/)) {
    if (!/^\[frame \d+\] /.test(block) || seen.has(block)) continue;
    seen.add(block);
    kept.push(block);
  }
  return kept.join("\n").trim();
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
  browser: Actor & { textLines?(): Promise<TextLine[] | null> },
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
  const seen = new Set<string>();
  let chars = 0;
  let previous: Screen | null = null;
  let includeNext = false;
  const addScreen = (screen: Screen): boolean => {
    if (included.has(screen.number)) return true;
    const remaining = maxChars - chars;
    if (remaining <= 0) return false;
    const whole = unseenText(screen, seen);
    const text = whole.slice(0, remaining);
    included.add(screen.number);
    if (text) {
      screens.push({ number: screen.number, y: screen.y, text });
      chars += text.length;
    }
    return text.length === whole.length;
  };
  const scan = await scanList(browser, maxScrolls, async (page, round) => {
    const text = String(page.text ?? "").trim();
    const lines = (await browser.textLines?.()) ?? null;
    const screen = { number: round + 1, y: Math.round(page.scroll?.y ?? 0), text, lines };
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
