/** Playwright launches an isolated Chrome or attaches to the session Chrome; observation and input go through one CDP session. */

import {
  type BrowserContext,
  type CDPSession,
  chromium,
  type Frame,
  type Browser as PlaywrightBrowser,
  type Page as PlaywrightPage,
} from "playwright-core";
import { sleep } from "../core/format.ts";
import { type Action, type Page, StalePage, type TextLine } from "../core/types.ts";
import type { Finding } from "../explore.ts";
import type { StorageState } from "../storage/auth.ts";
import { dispatchAction } from "./actions/index.ts";
import { connectLocal } from "./connect.ts";
import { DownloadTracker } from "./downloads.ts";
import { ExploreWatcher } from "./explore-watcher.ts";
import { FrameRegistry, frameOf } from "./frames.ts";
import { staleParts } from "./freshness.ts";
import { PendingTracker } from "./pending.ts";
import { guardDocuments } from "./request-guard.ts";
import {
  COMPAT,
  CONTEXTS,
  LIST_END,
  PAGE_CHECK,
  ROWS,
  SETTLE_ACTIVE_CAP_MS,
  SETTLE_CAP_MS,
  STATUS,
  settleScript,
  TAKE_WINDOWS,
  TRACK_WINDOWS,
  UNSEEN,
} from "./scripts/index.ts";
import { SentTracker } from "./sent.ts";
import { asset, READ_STATE, readState, type ViewChoice } from "./snapshot.ts";
import { readStorageState, restoreStorageState } from "./storage.ts";
import { TabManager } from "./tabs.ts";
import { DEFAULT_VIEWPORT, resolveViewport, type Viewport } from "./viewport.ts";

export { asset, DEFAULT_VIEWPORT, READ_STATE, resolveViewport, type ViewChoice, type Viewport };

/** What a run log needs to tell a block from a page that did not load. */
export interface PageCheck {
  http_status: number | null; // The main document's status; null when the browser records none (about:blank).
  title: string;
  challenge: string[];
  text_chars: number; // Visible text length; near 0 is a blank or still-loading page.
}

export interface OpenOptions {
  headless?: boolean;
  /** Attach to the session Chrome on this port instead of launching a throwaway one. */
  port?: number | null;
  /** With port: close tabs that never loaded when they time the connection out, say how many, and connect once more. */
  onStuckTabsClosed?: (count: number) => void;
  /** Attach to a Chrome on another host (Browser Run) by its CDP URL, with the headers it asks for. Instead of port. */
  endpoint?: { url: string; headers: Record<string, string>; timeout?: number } | null;
  /** Claude's choice of regions to focus on or skip when observing. */
  view?: ViewChoice | null;
  /** Keep the current tab in the session's tab file so later commands return to it. Off for a browser that is never re-attached. */
  rememberTab?: boolean;
  /** Note the pages that ask for a new window. For an engine that opens none (Lightpanda, Obscura), so the log shows it. */
  trackWindows?: boolean;
  /** Where Chrome saves files the page downloads. Absolute; made if missing. Local Chrome only. */
  downloadDir?: string | null;
  /** Exploring: refuse requests to hosts outside this list, and note what the pages report going wrong. Local Chrome only. */
  explore?: { allow: string[] } | null;
  /** Service boundary: refuse document navigations, redirects, and new tabs outside these hosts. */
  allowedDomains?: string[] | null;
  /** Fill in what the engine lacks (Obscura: iterable select.selectedOptions) so snapshot reads the page as in Chrome. */
  compat?: boolean;
  /** Override page viewport metrics (applied before initial navigation). */
  viewport?: Viewport | null;
}

export interface ConsoleEntry {
  level: string;
  text: string;
  ts: number;
}

export interface NetworkEntry {
  method: string;
  url: string;
  status: number | null;
  error?: string;
  ts: number;
}

export interface PointInfo {
  tag: string;
  role: string;
  label: string;
  change: "form" | "control" | null;
}

const MAX_LOG_ENTRIES = 100;

export class Browser {
  view: ViewChoice | null;
  readonly attached: boolean;
  private keepsTab = true;
  private tracksWindows = false;
  private compat = false;
  private guarded: string[] | null = null;
  private readonly downloads: DownloadTracker;
  private readonly explorer = new ExploreWatcher();
  private readonly tabs = new TabManager();
  private readonly sending = new SentTracker();
  private readonly pending = new PendingTracker();
  private readonly frameRegistry = new FrameRegistry();
  private readonly consoleLog: ConsoleEntry[] = [];
  private readonly networkLog: NetworkEntry[] = [];
  private readonly watchedPages = new WeakSet<PlaywrightPage>();
  browser!: PlaywrightBrowser;
  context!: BrowserContext;
  page!: PlaywrightPage;
  cdp!: CDPSession;

  private constructor(attached: boolean, view: ViewChoice | null, downloadDir: string | null) {
    this.attached = attached;
    this.view = view;
    this.downloads = new DownloadTracker(downloadDir);
  }

  /** Launch a throwaway Chrome for url, or attach to the session Chrome on port. */
  static async open(url: string | null = null, options: OpenOptions = {}): Promise<Browser> {
    const attached = (options.port ?? null) !== null || (options.endpoint ?? null) !== null;
    const instance = new Browser(attached, options.view ?? null, options.downloadDir ?? null);
    instance.keepsTab = options.rememberTab ?? true;
    instance.tracksWindows = options.trackWindows ?? false;
    instance.compat = options.compat ?? false;
    try {
      if (instance.attached) await instance.openAttached(url, options);
      else await instance.openThrowaway(url, options);
      return instance;
    } catch (error) {
      await instance.close();
      throw error;
    }
  }

  /** Connects to a running Chrome, by CDP URL or local port, and puts the run on its tab. */
  private async openAttached(url: string | null, options: OpenOptions): Promise<void> {
    const endpoint = options.endpoint ?? null;
    this.browser = endpoint
      ? await chromium.connectOverCDP(endpoint.url, {
          headers: endpoint.headers,
          ...(endpoint.timeout !== undefined ? { timeout: endpoint.timeout } : {}),
        })
      : await connectLocal(options.port as number, options.onStuckTabsClosed);
    this.context = this.browser.contexts()[0] ?? (await this.browser.newContext());
    await this.tabs.findPlaceholder(this.context);
    if (!options.explore && options.allowedDomains?.length) {
      const allow = options.allowedDomains;
      await guardDocuments(await this.browser.newBrowserCDPSession(), () => allow); // Before any page opens.
    }
    await this.explorer.watch(this.browser, this.context, this.tabs.openTabs(this.context), options.explore ?? null);
    this.page = await this.runTab(Boolean(url));
    this.cdp = await this.context.newCDPSession(this.page);
    if (options.viewport) await this.setViewport(options.viewport.width, options.viewport.height);
    this.downloads.allow(this.context);
    this.sending.watch(this.context);
    this.pending.watch(this.context);
    this.watchTelemetry();
    if (url) await this.page.goto(url, { waitUntil: "load" });
    await this.tabs.rememberTab(this.context, this.page, this.attached, this.keepsTab);
  }

  /** The tab of the attached Chrome to work on: a fresh one to open a URL on, else the one the session remembers. */
  private async runTab(fresh: boolean): Promise<PlaywrightPage> {
    if (!fresh) return await this.tabs.rememberedTab(this.context);
    // A saved profile may restore old tabs. The run owns exactly one fresh tab.
    const stale = this.tabs.openTabs(this.context);
    const page = await this.context.newPage();
    for (const old of stale) await old.close();
    return page;
  }

  /** Launches a Chrome of its own. launch() uses a throwaway profile. Never point this at a signed-in profile. */
  private async openThrowaway(url: string | null, options: OpenOptions): Promise<void> {
    const viewport = options.viewport ?? resolveViewport();
    this.browser = await chromium.launch({ channel: "chrome", headless: options.headless ?? true });
    this.context = await this.browser.newContext({ viewport: { ...viewport } });
    this.page = await this.context.newPage();
    this.cdp = await this.context.newCDPSession(this.page);
    this.downloads.allow(this.context);
    this.sending.watch(this.context);
    this.pending.watch(this.context);
    this.watchTelemetry();
    if (url) await this.page.goto(url, { waitUntil: "load" });
  }

  private watchTelemetry(): void {
    const attachPage = (p: PlaywrightPage) => {
      if (this.watchedPages.has(p)) return;
      this.watchedPages.add(p);
      p.on("console", (msg) => {
        if (this.consoleLog.length >= MAX_LOG_ENTRIES) this.consoleLog.shift();
        this.consoleLog.push({ level: msg.type(), text: msg.text().slice(0, 300), ts: Date.now() });
      });
      p.on("pageerror", (err) => {
        if (this.consoleLog.length >= MAX_LOG_ENTRIES) this.consoleLog.shift();
        this.consoleLog.push({ level: "pageerror", text: String(err?.message ?? err).slice(0, 300), ts: Date.now() });
      });
      p.on("response", (res) => {
        const status = res.status();
        if (status >= 400 || this.networkLog.length < MAX_LOG_ENTRIES) {
          if (this.networkLog.length >= MAX_LOG_ENTRIES) this.networkLog.shift();
          this.networkLog.push({
            method: res.request().method(),
            url: res.url().slice(0, 300),
            status,
            ts: Date.now(),
          });
        }
      });
      p.on("requestfailed", (req) => {
        if (this.networkLog.length >= MAX_LOG_ENTRIES) this.networkLog.shift();
        this.networkLog.push({
          method: req.method(),
          url: req.url().slice(0, 300),
          status: null,
          error: req.failure()?.errorText ?? "failed",
          ts: Date.now(),
        });
      });
    };
    for (const p of this.context.pages()) attachPage(p);
    this.context.on("page", attachPage);
  }

  getConsoleMessages(filter?: string): ConsoleEntry[] {
    if (!filter) return [...this.consoleLog];
    const needle = filter.toLowerCase();
    return this.consoleLog.filter(
      (e) => e.level.toLowerCase().includes(needle) || e.text.toLowerCase().includes(needle),
    );
  }

  getNetworkRequests(filter?: string): NetworkEntry[] {
    if (!filter) return [...this.networkLog];
    const needle = filter.toLowerCase();
    return this.networkLog.filter(
      (e) =>
        e.url.toLowerCase().includes(needle) ||
        e.method.toLowerCase().includes(needle) ||
        String(e.status ?? "").includes(needle) ||
        (e.error?.toLowerCase().includes(needle) ?? false),
    );
  }

  /** Lists open tabs with 1-based index and marks the active tab. */
  async listTabs(): Promise<{ index: number; active: boolean; url: string; title: string }[]> {
    const pages = this.tabs.openTabs(this.context);
    const out: { index: number; active: boolean; url: string; title: string }[] = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      out.push({
        index: i + 1,
        active: p === this.page,
        url: p.url(),
        title: await p.title().catch(() => ""),
      });
    }
    return out;
  }

  /** Opens a new tab (optionally navigating to url) and switches to it. */
  async openTab(url?: string): Promise<void> {
    const next = await this.context.newPage();
    if (url) await next.goto(url, { waitUntil: "load" });
    this.page = next;
    this.cdp = await this.context.newCDPSession(next);
    await this.tabs.rememberTab(this.context, this.page, this.attached, this.keepsTab);
  }

  /** Closes the 1-based tab index (or active tab if omitted) when more than one tab is open. */
  async closeTab(index?: number): Promise<boolean> {
    const pages = this.tabs.openTabs(this.context);
    if (pages.length <= 1) return false;
    const target = index !== undefined ? pages[index - 1] : this.page;
    if (!target) return false;
    await target.close();
    const remaining = this.tabs.openTabs(this.context);
    if (target === this.page && remaining.length > 0) {
      this.page = remaining[remaining.length - 1];
      this.cdp = await this.context.newCDPSession(this.page);
      await this.tabs.rememberTab(this.context, this.page, this.attached, this.keepsTab);
    }
    return true;
  }

  /** allowed_domains on an engine without a browser-wide CDP session (Lightpanda): the page is guarded. A later call replaces the hosts. */
  async guardDocuments(allow: string[]): Promise<void> {
    const guarding = this.guarded !== null;
    this.guarded = allow;
    if (!guarding) await guardDocuments(this.cdp, () => this.guarded ?? []);
  }

  takeFindings(): Finding[] {
    return this.explorer.take();
  }

  takeDownloads(): { name: string; bytes: number }[] {
    return this.downloads.take();
  }

  storageState(): Promise<StorageState> {
    return readStorageState(this.context, this.tabs.openTabs(this.context));
  }

  restore(state: StorageState, url: string): Promise<string[]> {
    return restoreStorageState(this.context, this.page, (expr) => this.evaluate(expr), state, url);
  }

  get version(): string {
    return this.browser.version();
  }

  // biome-ignore lint/suspicious/noExplicitAny: CDP methods and results are untyped here.
  call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    // biome-ignore lint/suspicious/noExplicitAny: see above.
    return this.cdp.send(method as any, params);
  }

  /** Makes a served engine report the same page geometry as Chrome. */
  async setViewport(width = DEFAULT_VIEWPORT.width, height = DEFAULT_VIEWPORT.height): Promise<void> {
    await this.cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }

  /** Read-only evaluation. A navigation in progress surfaces as StalePage. */
  // biome-ignore lint/suspicious/noExplicitAny: page values are untyped JSON.
  async evaluate(expression: string, options: { awaitPromise?: boolean } = {}): Promise<any> {
    let response: { exceptionDetails?: unknown; result?: { value?: unknown } };
    try {
      response = await this.call("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: options.awaitPromise ?? false,
      });
    } catch {
      throw new StalePage("Document changed during evaluation");
    }
    if (response.exceptionDetails) throw new StalePage("Document changed during evaluation");
    return response.result?.value ?? null;
  }

  /** The page's frames, the main one first. For tests. */
  frames(): Frame[] {
    return this.page.frames();
  }

  // biome-ignore lint/suspicious/noExplicitAny: page values are untyped JSON.
  private evaluateFor(node: unknown, expression: string): Promise<any> {
    return this.frameRegistry.evaluateFor(this.page, node, expression, (expr) => this.evaluate(expr));
  }

  private async settle(): Promise<void> {
    const start = performance.now();
    const activeDeadline = start + SETTLE_ACTIVE_CAP_MS;
    while (true) {
      if (this.pending.count(this.page) > 0) {
        const idle = await this.pending.waitUntilIdle(this.page, activeDeadline);
        if (!idle) {
          this.pending.ignoreCurrent(this.page);
          return;
        }
      }
      const remainingActive = Math.max(0, activeDeadline - performance.now());
      const remainingCap = Math.min(SETTLE_CAP_MS, remainingActive);
      await this.evaluate(settleScript({ capMs: remainingCap, activeCapMs: remainingActive }), {
        awaitPromise: true,
      });
      if (this.pending.count(this.page) === 0) return;
      if (performance.now() >= activeDeadline) {
        this.pending.ignoreCurrent(this.page);
        return;
      }
    }
  }

  async observe(): Promise<Page> {
    const left = await this.tabs.leaveClosedTab(this.context, this.page, this.attached, this.keepsTab);
    if (left) {
      this.page = left.page;
      this.cdp = left.cdp;
    }
    for (let i = 0; i < 10; i++) {
      let state: Page | null;
      try {
        await this.settle();
        // An engine whose windows are tracked opens no tabs. After a wait for one, this page is settled again.
        if (!this.tracksWindows && (await this.tabs.awaitNewTabs(this.context))) {
          await this.settle();
        }
        if (this.compat) await this.evaluate(COMPAT);
        if (this.tracksWindows) await this.evaluate(TRACK_WINDOWS);
        state = await this.evaluate(readState(this.view));
        if (state !== null) state.status = await this.evaluate(STATUS);
        if (state !== null) await this.frameRegistry.observe(this.page, state, this.view, this.compat);
        if (state !== null) await this.tabs.offerTabs(this.context, this.page, state);
      } catch (error) {
        if (!(error instanceof StalePage)) throw error;
        state = null;
      }
      if (state !== null) return state;
      await sleep(20);
    }
    throw new StalePage("Page did not settle");
  }

  async fresh(page: Page, action: Action | null = null): Promise<boolean> {
    return (await this.staleParts(page, action)).length === 0;
  }

  /** What differs from the observation: nothing when fresh. The parts are named for the run log only. */
  staleParts(page: Page, action: Action | null = null): Promise<string[]> {
    return staleParts(
      {
        evaluate: (expr) => this.evaluate(expr),
        evaluateFor: (node, expr) => this.evaluateFor(node, expr),
      },
      page,
      action,
    );
  }

  /** The text around observed elements, by node. Read-only. */
  async contexts(nodes: number[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const no of new Set(nodes.map(frameOf))) {
      const own = nodes.filter((n) => frameOf(n) === no);
      Object.assign(out, (await this.evaluateFor(own[0], `${CONTEXTS}(${JSON.stringify(own)})`)) ?? {});
    }
    return out;
  }

  /** Opens a page a scan has already visited, to come back to an item on it. Navigation only. */
  async goto(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: "load" });
  }

  /** The main document's page text as [text node id, value] lines; a region heading has id 0. */
  async textLines(): Promise<TextLine[] | null> {
    return (await this.evaluate(readState({ ...this.view, lines: true })))?.lines ?? null;
  }

  /** The text of each list or table item in view, top to bottom of the document. */
  async rows(): Promise<string[]> {
    return (await this.evaluate(ROWS)) ?? [];
  }

  /** The bottom of the main list's last item, in pixels from the top of the viewport; null without a list. */
  async listEnd(): Promise<number | null> {
    return (await this.evaluate(LIST_END)) ?? null;
  }

  /** Execute once. StalePage means nothing happened; MutationUncertain means do not retry. */
  async act(action: Action, page: Page, text: string | null = null): Promise<void> {
    const changed = await this.staleParts(page, action);
    if (changed.length) throw new StalePage("Page changed since this decision", changed);
    this.sending.reset();
    await dispatchAction(
      {
        page: this.page,
        frames: this.frameRegistry,
        downloads: this.downloads,
        compat: this.compat,
        evaluate: (expr) => this.evaluate(expr),
        evaluateFor: (node, expr) => this.evaluateFor(node, expr),
        call: (method, params) => this.call(method, params),
        switchTab: async (tabAction, tabPage) => {
          const switched = await this.tabs.switchTab(
            this.context,
            this.page,
            this.cdp,
            tabAction,
            tabPage,
            this.attached,
            this.keepsTab,
          );
          this.page = switched.page;
          this.cdp = switched.cdp;
        },
      },
      action,
      page,
      text,
    );
  }

  /** Whether a request other than a read left the pages since the last act began. */
  async sentRequest(): Promise<boolean> {
    return this.sending.any;
  }

  /** Read-only signs of why a page cannot be used: see PageCheck. */
  async check(): Promise<PageCheck> {
    return await this.evaluate(PAGE_CHECK);
  }

  /** Frames, canvases, and plugin objects in the page: parts whose content webhand does not observe. */
  async unseen(): Promise<Record<string, number>> {
    return (await this.evaluate(UNSEEN)) ?? {};
  }

  /** The new windows pages asked for since the last call (URLs). Only when trackWindows is on. */
  async ignoredWindows(): Promise<string[]> {
    return this.tracksWindows ? ((await this.evaluate(TAKE_WINDOWS)) ?? []) : [];
  }

  /** A PNG of the viewport. Read-only; typed values show in it. */
  async screenshot(): Promise<Buffer> {
    const response = await this.call("Page.captureScreenshot", { format: "png" });
    return Buffer.from(response.data, "base64");
  }

  /** A compact JPEG of the viewport for Jev Vision requests. Read-only. */
  async screenshotJpeg(quality = 70): Promise<string> {
    const response = await this.call("Page.captureScreenshot", { format: "jpeg", quality });
    return String(response.data ?? "");
  }

  /** Inspects the element at viewport coordinates (x, y) to enforce read-only guards on visual box clicks. */
  async inspectPoint(x: number, y: number): Promise<PointInfo | null> {
    const expr = `(() => {
      const el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
      if (!el) return null;
      const tag = (el.tagName || "").toLowerCase();
      const role = (el.getAttribute && el.getAttribute("role")) || "";
      const label = ((el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title"))) || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 80);
      const form = el.closest && el.closest("form");
      const method = form ? String(form.getAttribute("method") || "get").toLowerCase() : "";
      const type = String(el.getAttribute && el.getAttribute("type") || "").toLowerCase();
      let change = null;
      if (form && method !== "get" && (tag === "button" || (tag === "input" && (type === "submit" || type === "image")))) {
        change = "form";
      } else if (!form && (tag === "button" || role === "button")) {
        change = "control";
      }
      return { tag, role, label, change };
    })()`;
    return (await this.evaluate(expr)) as PointInfo | null;
  }

  /**
   * An attached session Chrome stays alive; only session.stopChrome() ends it. Closing a browser that
   * connectOverCDP attached to only disconnects: Chrome keeps its tabs and pages.
   */
  async close(): Promise<void> {
    if (!this.browser) return;
    if (this.attached) await this.cdp?.detach().catch(() => {});
    await this.browser.close().catch(() => {});
  }
}
