/** Waits for pending network requests and DOM mutations to settle before observing a page. */

import type { Page as PlaywrightPage } from "playwright-core";
import type { PendingTracker } from "./pending.ts";
import { SETTLE_ACTIVE_CAP_MS, SETTLE_CAP_MS, settleScript } from "./scripts/index.ts";

export async function settlePage(
  page: PlaywrightPage,
  pending: PendingTracker,
  evaluate: (expression: string, options?: { awaitPromise?: boolean }) => Promise<unknown>,
): Promise<void> {
  const start = performance.now();
  const activeDeadline = start + SETTLE_ACTIVE_CAP_MS;
  while (true) {
    if (pending.count(page) > 0) {
      const idle = await pending.waitUntilIdle(page, activeDeadline);
      if (!idle) {
        pending.ignoreCurrent(page);
        return;
      }
    }
    const remainingActive = Math.max(0, activeDeadline - performance.now());
    const remainingCap = Math.min(SETTLE_CAP_MS, remainingActive);
    await evaluate(settleScript({ capMs: remainingCap, activeCapMs: remainingActive }), { awaitPromise: true });
    if (pending.count(page) === 0) return;
    if (performance.now() >= activeDeadline) {
      pending.ignoreCurrent(page);
      return;
    }
  }
}
