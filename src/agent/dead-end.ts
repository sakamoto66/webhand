/**
 * A start link that leads to a page with nothing to operate, such as a moved item, is not the end: the site's home
 * and then the parent folder are opened instead, and Jev goes on from there. Only reading, on the same origin.
 */

import type { Attempt } from "./attempt.ts";
import { executed } from "./guards.ts";

const OPERABLE = new Set(["click", "hover", "fill", "select", "upload"]);

/** Pages that need a person: another address is not a way around them. */
const PERSON = new Set(["check", "sign_in"]);

/** The site's home, then the folder above the page. */
export function otherWaysIn(url: string): string[] {
  const at = URL.canParse(url) ? new URL(url) : null;
  if (!at || (at.protocol !== "http:" && at.protocol !== "https:")) return [];
  const home = `${at.origin}/`;
  const parent = new URL(".", `${at.origin}${at.pathname.replace(/\/$/, "")}`).href;
  const current = `${at.origin}${at.pathname}`;
  return [...new Set([home, parent])].filter((way) => way !== current);
}

export class DeadEnd {
  private ways: string[] | null = null;
  private readonly run: Attempt;

  constructor(run: Attempt) {
    this.run = run;
  }

  /** True when another way in was opened, so the attempt goes on. */
  async leaves(): Promise<boolean> {
    const run = this.run;
    const { browser, page } = run;
    if (!browser.goto || PERSON.has(String(page.status?.kind))) return false;
    if (executed(run.history).length > 0) return false;
    if ((page.actions ?? []).some((action: { kind: string }) => OPERABLE.has(action.kind))) return false;
    this.ways ??= otherWaysIn(String(page.url));
    const way = this.ways.shift();
    if (!way) return false;
    try {
      await browser.goto(way);
    } catch {
      run.throwIfAborted();
      return false;
    }
    run.throwIfAborted();
    run.recorder.event("dead_end", { attempt: run.number, opened: new URL(way).pathname });
    run.tacticalHints.push(
      "The start link led to a page with nothing to operate, so another page of the same site was opened. Find what the goal names from here.",
    );
    run.history.push({
      step: run.history.length + 1,
      attempt: run.number,
      kind: "recovery",
      operation: "DEAD_END",
      action: `Nothing to operate on the page. Opened ${way}`,
      text: null,
      url: page.url,
      page_changed: true,
    });
    run.page = await browser.observe();
    run.throwIfAborted();
    run.onChange(run.page);
    return true;
  }
}
