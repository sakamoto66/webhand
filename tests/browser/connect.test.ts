/** A tab that never loads blocks a CDP connection: it is closed and the connection made again. */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { expect, test } from "vitest";
import { connectCdp } from "../../src/browser/connect.ts";
import * as session from "../../src/storage/session.ts";

test.each(["http", "ws"])(
  "a tab that never loads is closed, over an %s address",
  async (scheme) => {
    const server = createServer(() => {}); // Never answers.
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const state = await session.startChrome();
    try {
      const base = `http://127.0.0.1:${state.port}`;
      const hanging = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const first = await chromium.connectOverCDP(base);
      const page = first.contexts()[0].pages()[0];
      await page.setContent(`<a href="${hanging}" target="_blank">open</a>`);
      await page.click("a", { noWaitAfter: true });
      await page.waitForTimeout(500);
      await first.close();
      const version = (await (await fetch(`${base}/json/version`)).json()) as { webSocketDebuggerUrl: string };
      const url = scheme === "http" ? base : version.webSocketDebuggerUrl;
      const closed: number[] = [];
      const browser = await connectCdp({ url, headers: {}, timeout: 3000 }, (count) => closed.push(count));
      expect(closed).toEqual([1]);
      await browser.close();
      await (await chromium.connectOverCDP(base, { timeout: 3000 })).close();
    } finally {
      server.closeAllConnections();
      server.close();
      await session.stopChrome(state);
    }
  },
  60_000,
);
