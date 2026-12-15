/** A page closing itself is reported through onPageClosed; our own Browser.close is not. */

import { expect, test, vi } from "vitest";
import { Browser } from "../../src/browser/index.ts";

test("onPageClosed fires for a page that closes itself, not for Browser.close", async () => {
  const closed: string[] = [];
  const browser = await Browser.open("data:text/html,<title>main</title>hi", {
    onPageClosed: (url) => closed.push(url),
  });
  try {
    const popup = await browser.context.newPage();
    await popup.goto("data:text/html,<title>popup</title>pop");
    await popup.close();
    await vi.waitFor(() => expect(closed).toEqual(["data:text/html,<title>popup</title>pop"]));
  } finally {
    await browser.close();
  }
  expect(closed).toHaveLength(1);
});
