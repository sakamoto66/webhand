/** Real headless Chrome on a local fixture. No model calls. */

import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { samePage } from "../../src/agent/guards.ts";
import { runAgent } from "../../src/agent/index.ts";
import { Budget } from "../../src/agent/outcomes.ts";
import { Browser } from "../../src/browser/index.ts";
import { Recorder } from "../../src/core/metrics.ts";
import { type Action, type HistoryEntry, type Page, StalePage } from "../../src/core/types.ts";
import { actionSpace, resolve } from "../../src/policies/base.ts";
import { ScriptedPolicy } from "../../src/policies/scripted.ts";
import { tmpPath } from "../helpers.ts";
import { find, fixture } from "./support.ts";

let browser: Browser;

const pageUrl = fixture(
  "nested-scroll.html",
  `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; min-height: 1800px; }
    .area { position: absolute; top: 30px; width: 160px; height: 100px; overflow-y: auto; overflow-x: hidden; }
    #first { left: 20px; }
    #second { left: 220px; }
    .content { height: 900px; }
    #hidden { display: none; left: 820px; }
    #horizontal { position: absolute; left: 420px; top: 30px; width: 100px; height: 60px; overflow-x: auto; overflow-y: hidden; }
    #horizontal > div { width: 600px; height: 30px; }
  </style><body>
    <div id="first" class="area"><div class="content"></div></div>
    <div id="second" class="area"><div style="height:700px"></div></div>
    <div id="hidden" class="area"><div class="content"></div></div>
    <div id="horizontal"><div></div></div>
    <script>
      const first = document.getElementById("first");
      const second = document.getElementById("second");
      second.scrollTop = second.scrollHeight;
      const host = document.createElement("div");
      host.style.cssText = "position:absolute;left:620px;top:30px";
      const root = host.attachShadow({mode:"open"});
      root.innerHTML = '<div id="shadow" style="width:160px;height:100px;overflow-y:auto"><div style="height:700px"></div></div>';
      document.body.append(host);
      window.__scrollers = { first, second, shadow: root.querySelector("#shadow") };
    </script>
  </body>`,
);
const emptyProgressUrl = fixture(
  "nested-scroll-empty-progress.html",
  `<!doctype html><meta charset="utf-8"><body style="margin:0">
    <div id="area" style="width:160px;height:100px;overflow-y:auto">
      <div style="height:2000px"></div>
    </div>
  </body>`,
);

beforeEach(async () => {
  browser = await Browser.open(pageUrl);
});

afterEach(async () => {
  await browser.close();
});

const nested = (page: Page): Action[] =>
  (page.actions as Action[]).filter((action) => action.kind === "scroll_element");

test("observes only visible vertical nested areas with numeric IDs and viewport rectangles, including open shadow DOM", async () => {
  const page = await browser.observe();
  const actions = nested(page);
  const first = actions.find((action) => action.rect.x === 20 && action.delta === 560);
  if (!first) throw new Error("first nested scroll action was not observed");
  expect(first).toMatchObject({
    kind: "scroll_element",
    id: expect.stringMatching(/^scroll_area_\d+_down$/),
    delta: 560,
    rect: { x: 20, y: 30, w: 160, h: 100 },
  });
  expect(Number.isInteger(first.node)).toBe(true);
  expect(actionSpace(page.actions)[2].get(first.id.toUpperCase())).toBe(first);
  expect(resolve(page, first.id.toUpperCase(), null).action).toBe(first);
  expect(actions.some((action) => action.node === first.node && action.delta === -560)).toBe(false);
  const again = nested(await browser.observe()).find((action) => action.rect.x === 20 && action.delta === 560);
  expect(again?.node).toBe(first.node);

  const shadow = actions.find((action) => action.rect.x === 620);
  if (!shadow) throw new Error("open shadow scroll action was not observed");
  expect(shadow).toMatchObject({ kind: "scroll_element", delta: 560, rect: { x: 620, y: 30, w: 160, h: 100 } });
  expect(actions.some((action) => action.node === shadow.node && action.delta === -560)).toBe(false);
  expect(actions.some((action) => action.rect.x === 220 && action.delta === -560)).toBe(true);
  expect(actions.some((action) => action.rect.x === 220 && action.delta === 560)).toBe(false);
  expect(actions.some((action) => action.rect.x === 420)).toBe(false);
  expect(actions.some((action) => action.rect.x === 820)).toBe(false);
});

test("scrolls only the chosen container by one 560 CSS px step", async () => {
  const page = await browser.observe();
  const action = nested(page).find((candidate) => candidate.rect.x === 20 && candidate.delta === 560);
  if (!action) throw new Error("first nested scroll action was not observed");
  await browser.act(action, page);

  expect(await browser.evaluate("window.__scrollers.first.scrollTop")).toBe(560);
  expect(await browser.evaluate("window.__scrollers.second.scrollTop")).toBe(600);
  expect(await browser.evaluate("window.__scrollers.shadow.scrollTop")).toBe(0);
  expect(await browser.evaluate("window.scrollY")).toBe(0);
});

test("offers only directions still available and preserves document-level scrolling", async () => {
  let page = await browser.observe();
  let actions = nested(page);
  const first = actions.filter((action) => action.rect.x === 20);
  expect(first.map((action) => action.delta)).toEqual([560]);
  const second = actions.filter((action) => action.rect.x === 220);
  expect(second.map((action) => action.delta)).toEqual([-560]);

  await browser.evaluate("window.__scrollers.first.scrollTop = window.__scrollers.first.scrollHeight");
  page = await browser.observe();
  actions = nested(page).filter((action) => action.rect.x === 20);
  expect(actions.map((action) => action.delta)).toEqual([-560]);

  const documentDown = find(page, (action) => action.id === "scroll_down");
  expect(documentDown).toMatchObject({ kind: "scroll", delta: 560 });
  await browser.act(documentDown, page);
  await browser.observe();
  expect(await browser.evaluate("window.scrollY")).toBe(560);
  expect(await browser.evaluate("window.__scrollers.first.scrollTop")).toBe(800);
});

test("refuses a stale target without scrolling it", async () => {
  const page = await browser.observe();
  const action = nested(page).find((candidate) => candidate.rect.x === 20 && candidate.delta === 560);
  if (!action) throw new Error("first nested scroll action was not observed");
  await browser.evaluate("window.__scrollers.first.style.overflowY = 'hidden'");

  await expect(browser.act(action, page)).rejects.toMatchObject({
    name: StalePage.name,
    changed: ["scroll_target"],
  });
  expect(await browser.evaluate("window.__scrollers.first.scrollTop")).toBe(0);
});

test("same-direction nested scrolls change progress with empty page text, while a stale action does not", async () => {
  await browser.close();
  browser = await Browser.open(emptyProgressUrl);
  const page = await browser.observe();
  expect(page.text).toBe("");
  const action = nested(page).find((candidate) => candidate.delta === 560);
  if (!action) throw new Error("nested scroll action was not observed");
  const operation = action.id.toUpperCase();
  const history: HistoryEntry[] = [];
  const recorder = new Recorder(join(tmpPath(), "nested-scroll-progress.jsonl"));
  let result: Awaited<ReturnType<typeof runAgent>>;
  try {
    result = await runAgent(
      browser,
      new ScriptedPolicy([{ operation }, { operation }]),
      { goal: "Scroll the panel down twice", steps: [], values: [] },
      recorder,
      new Budget(),
      { page, history },
    );
  } finally {
    recorder.close();
  }

  expect(result.outcome).toBe("GOAL_REPORTED");
  expect(result.page.text).toBe("");
  expect(history.filter((entry) => entry.kind === "scroll_element").map((entry) => entry.page_changed)).toEqual([
    true,
    true,
  ]);
  expect(result.page.marker.at(-1)).toEqual([[action.node, 1120]]);

  await expect(browser.act(action, result.page)).rejects.toBeInstanceOf(StalePage);
  const afterStale = await browser.observe();
  expect(samePage(result.page, afterStale)).toBe(true);
  expect(await browser.evaluate("document.querySelector('#area').scrollTop")).toBe(1120);
});
