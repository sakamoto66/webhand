/** Frames seen by one connection, acted on by another, as separate CLI commands are. Real Chrome, no model calls. */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Frame } from "playwright-core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Browser } from "../../src/browser/index.ts";
import { OK } from "../../src/commands/context.ts";
import { type Action, type Page, StalePage } from "../../src/core/types.ts";
import * as session from "../../src/storage/session.ts";
import { cli, readEvents, research } from "../helpers.ts";
import { isolate, ScriptedJev } from "../jev.ts";

// A select and a textarea: fields without selectedIndex, checked or readOnly of their own.
const INNER = `<!doctype html><title>inner</title>
  <input aria-label="Name"><textarea aria-label="Note"></textarea>
  <select aria-label="Size"><option>S</option><option>L</option></select>
  <button onclick="document.title='bought'">Buy</button>`;

// Two frames of the same document: the first one is hidden until the page shows it.
const OUTER = `<!doctype html><title>outer</title><body style="margin:0">
  <iframe id="a" src="/inner" width="400" height="150" style="display:none"></iframe>
  <iframe id="b" src="/inner" width="400" height="150"></iframe>`;

const WHOLE = { whole: true };

let server: Server;
let chrome: Awaited<ReturnType<typeof session.startChrome>>;
let url: string;
let log: string;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  ({ log, cleanup } = isolate());
  server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(request.url === "/inner" ? INNER : OUTER);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  chrome = await session.startChrome();
});

afterEach(async () => {
  await session.stopChrome(chrome);
  server.close();
  await cleanup();
});

/** One command: its own connection to the session's Chrome, closed afterwards. */
async function command<T>(open: string | null, use: (browser: Browser) => Promise<T>): Promise<T> {
  const browser = await Browser.open(open, { port: chrome.port, view: WHOLE });
  try {
    return await use(browser);
  } finally {
    await browser.close();
  }
}

/** What the next command reads back from the session's state file. */
const saved = (page: Page): Page => JSON.parse(JSON.stringify(page));

const frameActions = (page: Page, label: string, kind = "click") =>
  page.actions.filter((a: Action) => a.label === label && a.kind === kind && a.frame);

const child = (browser: Browser, id: string): Frame => {
  const frame = browser.frames().find((f) => f.name() === id);
  if (!frame) throw new Error(`No frame ${id}`);
  return frame;
};

const titles = async (browser: Browser) => [
  await child(browser, "a").evaluate(() => document.title),
  await child(browser, "b").evaluate(() => document.title),
];

const show = (browser: Browser) => browser.page.evaluate(() => document.getElementById("a")?.removeAttribute("style"));

test("a frame observed by one connection is acted on by the next", async () => {
  const page = saved(await command(url, (b) => b.observe()));
  await command(null, async (b) => {
    const [name] = frameActions(page, "Name", "fill");
    expect(await b.staleParts(page, name)).toEqual([]);
    await b.act(name as Action, page, "Mika");
    expect(await child(b, "b").evaluate(() => document.querySelector("input")?.value)).toBe("Mika");
  });
});

test("a frame's fields are still fresh after the state file's JSON round trip", async () => {
  await command(url, async (b) => {
    const page = saved(await b.observe());
    const [name] = frameActions(page, "Name", "fill");
    expect(await b.staleParts(page, name)).toEqual([]);
  });
});

test("a same-src frame shown later does not take the numbers of the one already seen", async () => {
  const first = await command(url, (b) => b.observe());
  const [before] = frameActions(first, "Buy");
  await command(null, show);
  const page = saved(await command(null, (b) => b.observe()));
  const buys = frameActions(page, "Buy");
  expect(buys).toHaveLength(2);
  const nodes = page.actions.filter((a: Action) => a.frame).map((a: Action) => `${a.kind}:${a.node}:${a.value ?? ""}`);
  expect(new Set(nodes).size).toBe(nodes.length);
  // The frame already seen keeps its number and nodes.
  expect(buys[1]).toMatchObject({ frame: before?.frame, node: before?.node });
  await command(null, async (b) => {
    await b.act(buys[1] as Action, page);
    expect(await titles(b)).toEqual(["inner", "bought"]);
  });
});

test("a same-src frame added before the one already seen does not take its numbers", async () => {
  const first = await command(url, (b) => b.observe());
  const [before] = frameActions(first, "Buy");
  await command(null, async (b) => {
    await b.page.evaluate(() => {
      const added = document.getElementById("b")?.cloneNode() as HTMLIFrameElement;
      added.id = "c";
      document.body.prepend(added);
    });
    await b.page.waitForFunction(() =>
      (document.getElementById("c") as HTMLIFrameElement).contentDocument?.querySelector("button"),
    );
  });
  const page = saved(await command(null, (b) => b.observe()));
  const buys = frameActions(page, "Buy");
  expect(new Set(buys.map((a: Action) => a.node)).size).toBe(2);
  // Frames are listed in the order they were made, so the one already seen is found by its number.
  const seen = buys.find((a: Action) => a.frame === before?.frame);
  expect(seen).toMatchObject({ node: before?.node });
  await command(null, async (b) => {
    await b.act(seen as Action, page);
    expect(await child(b, "b").evaluate(() => document.title)).toBe("bought");
    expect(await child(b, "c").evaluate(() => document.title)).toBe("inner");
  });
});

test("of two identical frames, an action reaches its own one only", async () => {
  await command(url, show);
  const page = saved(await command(null, (b) => b.observe()));
  const buys = frameActions(page, "Buy");
  await command(null, async (b) => {
    await b.act(buys[1] as Action, page);
    expect(await titles(b)).toEqual(["inner", "bought"]);
  });
});

test("an action saved for a frame that was replaced stays stale", async () => {
  const page = saved(await command(url, (b) => b.observe()));
  await command(null, async (b) => {
    await b.page.evaluate(() => {
      const old = document.getElementById("b") as HTMLIFrameElement;
      old.replaceWith(old.cloneNode());
    });
    await b.page.waitForFunction(() =>
      (document.getElementById("b") as HTMLIFrameElement).contentDocument?.querySelector("button"),
    );
  });
  // The next command observes the new frame (seeding it with the freed number) before the old action is tried.
  await command(null, async (b) => {
    await b.observe();
    const [buy] = frameActions(page, "Buy");
    await expect(b.act(buy as Action, page)).rejects.toThrow(StalePage);
    expect(await child(b, "b").evaluate(() => document.title)).toBe("inner");
  });
});

test("run right after start types into an iframe without a stale choice", async () => {
  expect((await research("start", "--task", "frame_checkout", "--value", "Name=Mika Tanaka")).code).toBe(OK);
  ScriptedJev.moves = [
    ["TYPE_TEXT", "Name", "Name"],
    ["CLICK", "Place order", null],
    ["DONE", null, null],
  ];
  expect((await cli("run")).code).toBe(OK);
  const events = readEvents(log);
  expect(events.filter((e) => /stale/i.test(`${e.type} ${e.error ?? ""}`))).toEqual([]);
  expect(session.load()?.history.map((h: Record<string, unknown>) => h.operation)).toEqual(["TYPE_TEXT", "CLICK"]);
  await research("finish", "--status", "done");
  expect(readEvents(log).at(-1).verified).toBe(true);
});
