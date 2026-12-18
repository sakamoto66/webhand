/** Real Chrome settle tests: delayed XHR/fetch, chained fetch, ARIA loading indicators, long-poll cap, and normal pages. */

import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Browser } from "../../src/browser/index.ts";
import { SETTLE_ACTIVE_CAP_MS, SETTLE_CAP_MS, settleScript } from "../../src/browser/scripts/index.ts";
import type { Page } from "../../src/core/types.ts";

function hasAction(page: Page, label: string): boolean {
  return page.actions.some((a: { label?: string }) => a.label === label);
}

let server: Server | undefined;
let browser: Browser | undefined;
const openResponses = new Set<ServerResponse>();

async function startServer(pages: Record<string, string>): Promise<string> {
  server = createServer((request, response) => {
    const path = request.url ?? "/";
    if (path === "/api/slow") {
      setTimeout(() => {
        if (!response.writableEnded) {
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ label: "Fetched item" }));
        }
      }, 350);
      return;
    }
    if (path === "/api/step1") {
      setTimeout(() => {
        if (!response.writableEnded) {
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ next: "/api/step2" }));
        }
      }, 250);
      return;
    }
    if (path === "/api/step2") {
      setTimeout(() => {
        if (!response.writableEnded) {
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ final: "Chained ready" }));
        }
      }, 250);
      return;
    }
    if (path === "/api/longpoll") {
      openResponses.add(response);
      response.on("close", () => openResponses.delete(response));
      response.writeHead(200, { "content-type": "application/json" });
      return;
    }
    const html = pages[path];
    if (html !== undefined) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    response.writeHead(404).end("not found");
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(() => {
  vi.stubEnv("WIZ_BROWSER_SETTLE_QUIET_MS", "150");
});

afterEach(async () => {
  for (const res of openResponses) res.destroy();
  openResponses.clear();
  await browser?.close();
  browser = undefined;
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

test("observe waits for delayed fetch (>150ms) and observes rendered DOM", async () => {
  const base = await startServer({
    "/": `<!doctype html><body><div id="out">Loading...</div><script>
      fetch('/api/slow').then(r => r.json()).then(d => {
        const b = document.createElement('button');
        b.textContent = d.label;
        document.getElementById('out').replaceWith(b);
      });
    </script></body>`,
  });
  browser = await Browser.open(`${base}/`);
  const page = await browser.observe();
  expect(page.text).toContain("Fetched item");
  expect(hasAction(page, "Fetched item")).toBe(true);
});

test("observe waits for delayed XMLHttpRequest (>150ms) and observes rendered DOM", async () => {
  const base = await startServer({
    "/": `<!doctype html><body><div id="out">Empty</div><script>
      const xhr = new XMLHttpRequest();
      xhr.open('GET', '/api/slow');
      xhr.onload = () => {
        const d = JSON.parse(xhr.responseText);
        const b = document.createElement('button');
        b.textContent = 'XHR ' + d.label;
        document.getElementById('out').replaceWith(b);
      };
      xhr.send();
    </script></body>`,
  });
  browser = await Browser.open(`${base}/`);
  const page = await browser.observe();
  expect(page.text).toContain("XHR Fetched item");
  expect(hasAction(page, "XHR Fetched item")).toBe(true);
});

test("observe waits for chained fetch requests before observing", async () => {
  const base = await startServer({
    "/": `<!doctype html><body><div id="out">Step 0</div><script>
      fetch('/api/step1').then(r => r.json()).then(d => fetch(d.next)).then(r => r.json()).then(d => {
        const b = document.createElement('button');
        b.textContent = d.final;
        document.getElementById('out').replaceWith(b);
      });
    </script></body>`,
  });
  browser = await Browser.open(`${base}/`);
  const page = await browser.observe();
  expect(page.text).toContain("Chained ready");
  expect(hasAction(page, "Chained ready")).toBe(true);
});

test("observe waits for visible aria-busy and indeterminate progressbar to clear", async () => {
  const base = await startServer({
    "/busy": `<!doctype html><body>
      <div id="spinner" aria-busy="true" style="width:40px;height:40px">Loading...</div>
      <script>
        setTimeout(() => {
          const s = document.getElementById('spinner');
          s.setAttribute('aria-busy', 'false');
          s.innerHTML = '<button>Busy cleared</button>';
        }, 350);
      </script></body>`,
    "/progress": `<!doctype html><body>
      <div id="bar" role="progressbar" style="width:100px;height:12px">Working</div>
      <script>
        setTimeout(() => {
          document.getElementById('bar').remove();
          const b = document.createElement('button');
          b.textContent = 'Progress done';
          document.body.append(b);
        }, 350);
      </script></body>`,
  });

  browser = await Browser.open(`${base}/busy`);
  const busyPage = await browser.observe();
  expect(hasAction(busyPage, "Busy cleared")).toBe(true);
  await browser.close();
  browser = undefined;

  browser = await Browser.open(`${base}/progress`);
  const progressPage = await browser.observe();
  expect(hasAction(progressPage, "Progress done")).toBe(true);
});

test("observe does not wait unnecessarily on hidden aria-busy or determinate progressbar", async () => {
  const base = await startServer({
    "/": `<!doctype html><body>
      <div aria-busy="true" style="display:none;width:40px;height:40px">Hidden 1</div>
      <div aria-busy="true" style="visibility:hidden;width:40px;height:40px">Hidden 2</div>
      <div aria-busy="true" style="opacity:0;width:40px;height:40px">Hidden 3</div>
      <div style="opacity:0"><div aria-busy="true" style="width:40px;height:40px">Ancestor hidden</div></div>
      <div aria-busy="true" style="width:0;height:0">Hidden 4</div>
      <div role="progressbar" aria-valuenow="50" style="width:100px;height:12px">50%</div>
      <button>Ready now</button>
    </body>`,
  });
  browser = await Browser.open(`${base}/`);
  const started = performance.now();
  const page = await browser.observe();
  const elapsed = performance.now() - started;
  expect(hasAction(page, "Ready now")).toBe(true);
  expect(elapsed).toBeLessThan(1000);
});

test("long-polling fetch caps at SETTLE_ACTIVE_CAP_MS once and is ignored on next observe", async () => {
  const base = await startServer({
    "/": `<!doctype html><body><button>Always here</button><script>
      fetch('/api/longpoll').catch(() => {});
    </script></body>`,
  });
  browser = await Browser.open(`${base}/`);

  const firstStart = performance.now();
  const firstPage = await browser.observe();
  const firstElapsed = performance.now() - firstStart;
  expect(hasAction(firstPage, "Always here")).toBe(true);
  expect(firstElapsed).toBeGreaterThanOrEqual(SETTLE_ACTIVE_CAP_MS - 100);
  expect(firstElapsed).toBeLessThan(SETTLE_ACTIVE_CAP_MS + 1500);

  const secondStart = performance.now();
  const secondPage = await browser.observe();
  const secondElapsed = performance.now() - secondStart;
  expect(hasAction(secondPage, "Always here")).toBe(true);
  expect(secondElapsed).toBeLessThan(1000);
});

test("normal page settles with low latency and DOM-only churn caps at SETTLE_CAP_MS", async () => {
  const base = await startServer({
    "/normal": `<!doctype html><body><button>Plain</button></body>`,
    "/churn": `<!doctype html><body><p id="c">0</p><script>
      let n = 0;
      setInterval(() => { document.getElementById('c').textContent = String(++n); }, 20);
    </script></body>`,
  });
  browser = await Browser.open(`${base}/normal`);
  const normalStart = performance.now();
  const normalPage = await browser.observe();
  expect(hasAction(normalPage, "Plain")).toBe(true);
  expect(performance.now() - normalStart).toBeLessThan(1000);
  await browser.close();
  browser = undefined;

  browser = await Browser.open(`${base}/churn`);
  const churnStart = performance.now();
  await browser.observe();
  const churnElapsed = performance.now() - churnStart;
  expect(churnElapsed).toBeGreaterThanOrEqual(SETTLE_CAP_MS - 100);
  expect(churnElapsed).toBeLessThan(SETTLE_CAP_MS + 1500);
});

test("settleScript keeps activeCapMs after loading clears past capMs so delayed render still settles", async () => {
  const base = await startServer({
    "/": `<!doctype html><body>
      <div id="spinner" aria-busy="true" style="width:40px;height:40px">Loading...</div>
      <script>
        setTimeout(() => {
          document.getElementById('spinner').setAttribute('aria-busy', 'false');
          setTimeout(() => {
            const b = document.createElement('button');
            b.textContent = 'Rendered after capMs';
            document.body.append(b);
          }, 50);
        }, 250);
      </script>
    </body>`,
  });
  browser = await Browser.open(`${base}/`);
  await browser.evaluate(settleScript({ capMs: 150, activeCapMs: 1500 }), { awaitPromise: true });
  const text = await browser.evaluate("document.body.textContent");
  expect(text).toContain("Rendered after capMs");
});
