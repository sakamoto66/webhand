/** Rows of tables beyond the viewport, given to Jev as page.offscreen_tables. Real headless Chrome, no model calls. */

import { afterEach, expect, test } from "vitest";
import { Browser, type ViewChoice } from "../../src/browser/index.ts";
import { modelState } from "../../src/policies/base.ts";
import { fixture } from "./support.ts";

let browser: Browser | null = null;

async function observe(url: string, view: ViewChoice | null = null) {
  browser = await Browser.open(url, { view });
  return browser.observe();
}

afterEach(async () => {
  await browser?.close();
  browser = null;
});

const row = (i: number, extra = "") =>
  `<tr style="height:40px"><td>Item-${String(i).padStart(3, "0")}</td><td>$${i}.00</td>${extra}</tr>`;

function tablePage(rows: number, extra = ""): string {
  const body = Array.from({ length: rows }, (_, i) => row(i + 1)).join("");
  return fixture(
    `offscreen-${rows}.html`,
    `<title>Report</title><main><h1>Report</h1>
    <table><caption>Orders</caption><tr style="height:40px"><th>Product</th><th>Price</th></tr>${body}</table>${extra}</main>`,
  );
}

test("only the rows beyond the viewport are given, with where they are", async () => {
  const page = await observe(tablePage(40));
  const tables = page.offscreen_tables;
  expect(tables.text).toMatch(/^## table 1: Orders \(\d+ of 41 rows beyond the viewport\)\n@ below 100px\n/);
  expect(tables.text).toContain("Item-040 | $40.00");
  expect(tables.text).toMatch(/\n@ below [2-9]00px\n/); // A position line each time the position changes.
  // Rows in view are in the page text, not here.
  expect(page.text).toContain("Item-001");
  expect(tables.text).not.toContain("Item-001");
  expect(tables.text).not.toContain("Product | Price");
  const beyond = Number(/\((\d+) of/.exec(tables.text)?.[1]);
  const shownRows = tables.text.split("\n").filter((line: string) => line.startsWith("Item-"));
  expect(shownRows).toHaveLength(beyond);
  expect(tables.chars).toEqual([tables.text.length + 1, tables.text.length + 1]);
  // The freshness marker and the page text do not change with it.
  expect(page.text).not.toContain("Item-040");
  expect(await browser?.fresh(page)).toBe(true);
  expect(modelState(page, [], { goal: "g", steps: [], values: [] }).page).toMatchObject({
    offscreen_tables: { text: tables.text, chars: tables.chars },
  });
});

test("rows above the viewport are given after scrolling down, and below ones still are", async () => {
  browser = await Browser.open(tablePage(60));
  await browser.evaluate("scrollTo(0, 1000)");
  const page = await browser.observe();
  expect(page.offscreen_tables.text).toMatch(/\n@ above \d+px\nItem-001 \| \$1\.00\n/);
  expect(page.offscreen_tables.text).toContain("Product | Price");
  expect(page.offscreen_tables.text).toMatch(/\n@ below 100px\n/);
  expect(page.offscreen_tables.text).toContain("Item-060");
});

test("past the limit rows are cut whole and the rest is counted", async () => {
  const page = await observe(tablePage(300));
  const { text, chars } = page.offscreen_tables;
  expect(chars[0]).toBeLessThanOrEqual(2000);
  expect(chars[1]).toBeGreaterThan(2000);
  expect(text).toMatch(new RegExp(`\\n\\.\\.\\. ${chars[1] - chars[0]} more characters$`));
  // The last row given is whole.
  expect(text.split("\n").at(-2)).toMatch(/^(Item-\d{3} \| \$\d+\.00|@ below \d+px)$/);
});

test("a field's value in a row is never read", async () => {
  const secret = `<table>${row(1)}<tr><td>Login</td><td><input type="password" value="hunter2" aria-label="Pass"><input value="typed-value"></td></tr></table>`;
  const url = fixture("offscreen-secret.html", `<title>S</title><div style="height:3000px"></div>${secret}`);
  const page = await observe(url);
  expect(page.offscreen_tables.text).toContain("Item-001");
  expect(page.offscreen_tables.text).not.toContain("hunter2");
  expect(page.offscreen_tables.text).not.toContain("typed-value");
});

test("no field without a table beyond the viewport, or when the read layer reads tables", async () => {
  expect(
    (await observe(fixture("no-table.html", "<p>Plain</p><div style='height:3000px'></div><p>End</p>")))
      .offscreen_tables,
  ).toBeUndefined();
  await browser?.close();
  expect((await observe(tablePage(3))).offscreen_tables).toBeUndefined();
  await browser?.close();
  const read = await observe(tablePage(40), { read: ["table"] });
  expect(read.offscreen_tables).toBeUndefined();
  expect(read.read.text).toContain("Item-040");
});

test("a table hidden or in a skipped region is not given", async () => {
  const url = fixture(
    "offscreen-hidden.html",
    `<title>H</title><div style="height:3000px"></div>
    <table style="display:none">${row(1)}</table>
    <aside><table>${row(2)}</table></aside>`,
  );
  const page = await observe(url, { skip: ["aside"] });
  expect(page.offscreen_tables).toBeUndefined();
  await browser?.close();
  const nested = fixture(
    "offscreen-nested.html",
    `<title>N</title><div style="height:3000px"></div><table><tr><td>Outer<table>${row(7)}</table></td></tr></table>`,
  );
  const tables = (await observe(nested)).offscreen_tables;
  expect(tables.text.match(/## table/g)).toHaveLength(1);
});
