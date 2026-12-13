/** Real headless Chrome on a local fixture. No model calls. */

import { expect, test } from "vitest";
import { Browser } from "../../src/browser/index.ts";
import { scrollRead } from "../../src/scans/scroll-read.ts";
import { fixture } from "./support.ts";

// Rows that read the same, a header that stays on every screen, and screens that overlap.
const rows = Array.from({ length: 60 }, (_, i) => `<div style="height:60px">Widget ${i}<br>Qty 1</div>`).join("");
const url = fixture(
  "scroll-read-lines.html",
  `<!doctype html><meta charset="utf-8"><body style="margin:0">
    <header style="position:fixed;top:0;right:0">Fixed menu</header>${rows}</body>`,
);

test("scrollRead returns each line of the page once, keeping rows that read the same", async () => {
  const browser = await Browser.open(url);
  try {
    const result = await scrollRead(browser);
    const lines = result.screens.flatMap((screen) => screen.text.split("\n"));
    expect(result.screens.length).toBeGreaterThan(1);
    expect(lines.filter((line) => line === "Qty 1")).toHaveLength(60);
    expect(lines.filter((line) => line.startsWith("Widget "))).toHaveLength(60);
    expect(lines.filter((line) => line === "Fixed menu")).toHaveLength(1);
  } finally {
    await browser.close();
  }
});
