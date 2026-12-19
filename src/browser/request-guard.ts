/**
 * Keeping a run inside its hosts: CDP's Fetch pauses each request, redirect hops included, and a refused one is failed
 * before it is sent. Playwright's route does not see redirect hops.
 */

import type { CDPSession } from "playwright-core";
import { hostAllowed } from "../core/hosts.ts";

/**
 * allowed_domains: document requests outside the hosts are refused, while the session lasts. A Chrome browser session
 * covers every tab and frame, new ones included; Lightpanda's page session covers its one page and the windows that
 * page asks for.
 */
export async function guardDocuments(cdp: CDPSession, allow: () => string[]): Promise<void> {
  cdp.on("Fetch.requestPaused", (paused) => {
    const { requestId } = paused;
    const refused = paused.resourceType === "Document" && !hostAllowed(paused.request.url, allow());
    const answer = refused
      ? cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
      : cdp.send("Fetch.continueRequest", { requestId });
    answer.catch(() => {}); // A request left unanswered stays paused: nothing is sent.
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] });
}
