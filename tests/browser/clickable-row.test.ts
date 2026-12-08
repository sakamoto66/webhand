/** Real headless Chrome tests for clickable table row detection (HJ-29). */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { Browser } from "../../src/browser/index.ts";
import { find, fixture } from "./support.ts";

let browser: Browser | null = null;
let server: ReturnType<typeof createServer> | null = null;

afterEach(async () => {
  await browser?.close();
  browser = null;
  if (server) {
    const active = server;
    await new Promise<void>((resolve) => active.close(() => resolve()));
    server = null;
  }
});

test("exposes <tr title='http://...'> with JS event delegation as clickable and navigates on click", async () => {
  const srv = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (req.url === "/detail/144") {
      res.end(
        "<!doctype html><html><head><title>Attribute 144</title></head><body><h1>Color Attribute</h1></body></html>",
      );
      return;
    }
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    res.end(`<!doctype html><html><head><title>Attributes</title></head><body>
      <table id="attributeGrid_table">
        <thead><tr><th>Code</th><th>Label</th></tr></thead>
        <tbody>
          <tr title="${base}/detail/144"><td>color</td><td>Color</td></tr>
        </tbody>
      </table>
      <script>
        document.querySelector("#attributeGrid_table tbody").addEventListener("click", (e) => {
          const row = e.target.closest("tr[title]");
          if (row) location.href = row.getAttribute("title");
        });
      </script>
    </body></html>`);
  });
  server = srv;
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address() as AddressInfo;

  browser = await Browser.open(`http://127.0.0.1:${port}/`);
  const page = await browser.observe();
  const row = find(page, (a) => a.role === "clickable" && a.label.includes("color"));
  expect(row).toBeDefined();
  if (!row) throw new Error("clickable row not found");
  await browser.act(row, page);
  const next = await browser.observe();
  expect(next.title).toBe("Attribute 144");
  expect(next.text).toContain("Color Attribute");
});

test("exposes data rows with table/tbody inherited cursor: pointer while hiding containers and header/footer rows", async () => {
  const url = fixture(
    "inherited_pointer_table.html",
    `<!doctype html><html><body>
      <style>
        table.grid, table.grid tbody { cursor: pointer; }
      </style>
      <table class="grid">
        <thead><tr><th>Name</th><th>Status</th></tr></thead>
        <tbody>
          <tr><td>Alpha Row</td><td>Active</td></tr>
          <tr><th>Group Only</th></tr>
        </tbody>
        <tfoot><tr><td>Footer Summary</td><td>1</td></tr></tfoot>
      </table>
    </body></html>`,
  );

  browser = await Browser.open(url);
  const page = await browser.observe();
  const clickables = page.actions.filter((a: { role: string }) => a.role === "clickable");
  expect(clickables).toHaveLength(1);
  expect(clickables[0].label).toContain("Alpha Row");
});

test("aggregates per-td cursor: pointer into 1 clickable action per row", async () => {
  const url = fixture(
    "cell_pointer_table.html",
    `<!doctype html><html><body>
      <style>
        td.clickable-cell { cursor: pointer; }
      </style>
      <table>
        <tbody>
          <tr>
            <td class="clickable-cell">First Col</td>
            <td class="clickable-cell">Second Col</td>
            <td class="clickable-cell">Third Col</td>
          </tr>
        </tbody>
      </table>
    </body></html>`,
  );

  browser = await Browser.open(url);
  const page = await browser.observe();
  const clickables = page.actions.filter((a: { role: string }) => a.role === "clickable");
  expect(clickables).toHaveLength(1);
  expect(clickables[0].label).toContain("First Col");
});

test("exposes data rows with data-href, data-url, or data-link attributes", async () => {
  const url = fixture(
    "data_attr_rows.html",
    `<!doctype html><html><body>
      <table>
        <tbody>
          <tr data-href="/row/1"><td>Row One</td></tr>
          <tr data-url="/row/2"><td>Row Two</td></tr>
          <tr data-link="/row/3"><td>Row Three</td></tr>
        </tbody>
      </table>
    </body></html>`,
  );

  browser = await Browser.open(url);
  const page = await browser.observe();
  const clickables = page.actions.filter((a: { role: string }) => a.role === "clickable");
  expect(clickables).toHaveLength(3);
  expect(clickables.map((a: { label: string }) => a.label)).toEqual([
    expect.stringContaining("Row One"),
    expect.stringContaining("Row Two"),
    expect.stringContaining("Row Three"),
  ]);
});

test("does not expose plain non-clickable table rows", async () => {
  const url = fixture(
    "plain_table.html",
    `<!doctype html><html><body>
      <table>
        <thead><tr><th>Item</th><th>Qty</th></tr></thead>
        <tbody>
          <tr><td>Notebook</td><td>5</td></tr>
          <tr><td>Pen</td><td>10</td></tr>
        </tbody>
      </table>
    </body></html>`,
  );

  browser = await Browser.open(url);
  const page = await browser.observe();
  expect(page.actions.filter((a: { kind?: string }) => a.kind !== "wait")).toEqual([]);
});

test("does not expose tr when the row contains interactive elements such as a[href], button, or input", async () => {
  const url = fixture(
    "interactive_rows.html",
    `<!doctype html><html><body>
      <style>
        tbody.row-pointer tr { cursor: pointer; }
      </style>
      <table>
        <tbody class="row-pointer">
          <tr title="http://example.com/1"><td>Row Link</td><td><a href="#edit">Edit</a></td></tr>
          <tr data-href="/row/2"><td>Row Button</td><td><button type="button">Inspect</button></td></tr>
          <tr data-url="/row/3"><td><input type="checkbox" aria-label="Select row"></td><td>Row Check</td></tr>
        </tbody>
      </table>
    </body></html>`,
  );

  browser = await Browser.open(url);
  const page = await browser.observe();
  expect(page.actions.filter((a: { role: string }) => a.role === "clickable")).toEqual([]);
  expect(find(page, (a) => a.role === "link" && a.label === "Edit")).toBeDefined();
  expect(find(page, (a) => a.role === "button" && a.label === "Inspect")).toBeDefined();
  expect(find(page, (a) => a.role === "checkbox" && a.label === "Select row")).toBeDefined();
});

test("does not falsely expose table rows when cursor: pointer is inherited from body", async () => {
  const url = fixture(
    "body_pointer_table.html",
    `<!doctype html><html><body style="cursor: pointer">
      <table>
        <tbody>
          <tr><td>Plain Body Inherited</td><td>Value</td></tr>
        </tbody>
      </table>
    </body></html>`,
  );

  browser = await Browser.open(url);
  const page = await browser.observe();
  expect(page.actions.filter((a: { role: string }) => a.role === "clickable")).toEqual([]);
});
