/** Playwright launches an isolated Chrome or attaches to the session Chrome; observation and input go through one CDP session. */

import type {
  BrowserContext,
  CDPSession,
  Frame,
  Browser as PlaywrightBrowser,
  Page as PlaywrightPage,
} from "playwright-core";
import { sleep } from "../core/format.ts";
import { type Action, type Page, StalePage, type TextLine } from "../core/types.ts";
import type { Finding } from "../explore.ts";
import type { StorageState } from "../storage/auth.ts";
import { dispatchAction } from "./actions/index.ts";
import { DownloadTracker } from "./downloads.ts";
import { ExploreWatcher } from "./explore-watcher.ts";
import { FrameRegistry, frameOf } from "./frames.ts";
import { staleParts } from "./freshness.ts";
import { openAttachedBrowser, openThrowawayBrowser } from "./open.ts";
import { PendingTracker } from "./pending.ts";
import { inspectPoint, type PointInfo } from "./point.ts";
import { guardDocuments } from "./request-guard.ts";
import {
  COMPAT,
  CONTEXTS,
  LIST_END,
  PAGE_CHECK,
  ROWS,
  STATUS,
  TAKE_WINDOWS,
  TRACK_WINDOWS,
  UNSEEN,
} from "./scripts/index.ts";
import { SentTracker } from "./sent.ts";
import { settlePage } from "./settle.ts";
import { asset, READ_STATE, readState, type ViewChoice } from "./snapshot.ts";
import { readStorageState, restoreStorageState } from "./storage.ts";
import { TabManager } from "./tabs.ts";
import { type ConsoleEntry, type NetworkEntry, TelemetryTracker } from "./telemetry.ts";
import type { OpenOptions, PageCheck, PageClosedInfo } from "./types.ts";
import { DEFAULT_VIEWPORT, resolveViewport, type Viewport } from "./viewport.ts";

export {
  asset,
  type ConsoleEntry,
  DEFAULT_VIEWPORT,
  type NetworkEntry,
  type OpenOptions,
  type PageCheck,
  type PageClosedInfo,
  type PointInfo,
  READ_STATE,
  resolveViewport,
  type ViewChoice,
  type Viewport,
};

export class Browser {
  view: ViewChoice | null;
  readonly attached: boolean;
  private keepsTab = true;
  private tracksWindows = false;
  private compat = false;
  private onPageClosed: ((info: PageClosedInfo) => void) | null = null;
  private closing = false;
  private browserDisconnected = false;
  private readonly watchedPages = new WeakSet<object>();
  private readonly intentionallyClosingPages = new WeakSet<PlaywrightPage>();
  private guarded: string[] | null = null;
  private readonly downloads: DownloadTracker;
  private readonly explorer = new ExploreWatcher();
  private readonly tabs = new TabManager();
  private readonly sending = new SentTracker();
  private readonly pending = new PendingTracker();
  private readonly frameRegistry = new FrameRegistry();
  private readonly telemetry = new TelemetryTracker();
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
    instance.onPageClosed = options.onPageClosed ?? null;
    instance.keepsTab = options.rememberTab ?? true;
    instance.tracksWindows = options.trackWindows ?? false;
    instance.compat = options.compat ?? false;
    try {
      const watch = (ctx: BrowserContext) => instance.watchContext(ctx);
      const opened = instance.attached
        ? await openAttachedBrowser(
            url,
            options,
            instance.tabs,
            instance.explorer,
            watch,
            async (cdp, w, h) => {
              await cdp.send("Emulation.setDeviceMetricsOverride", {
                width: w,
                height: h,
                deviceScaleFactor: 1,
                mobile: false,
              });
            },
            instance.attached,
            instance.keepsTab,
          )
        : await openThrowawayBrowser(url, options, watch);
      instance.browser = opened.browser;
      instance.context = opened.context;
      instance.page = opened.page;
      instance.cdp = opened.cdp;
      opened.browser.on("disconnected", () => {
        if (!instance.closing) instance.browserDisconnected = true;
      });
      return instance;
    } catch (error) {
      await instance.close();
      throw error;
    }
  }

  private watchContext(context: BrowserContext): void {
    this.downloads.allow(context);
    this.sending.watch(context);
    this.pending.watch(context);
    this.telemetry.watch(context);
    if (this.onPageClosed) {
      context.on("page", (page) => this.watchPageClose(page));
      for (const page of context.pages()) this.watchPageClose(page);
    }
  }

  /** Reports a page closing itself (e.g. `window.close()`), unless this Browser is closing on purpose. */
  private watchPageClose(page: PlaywrightPage): void {
    if (this.watchedPages.has(page)) return;
    this.watchedPages.add(page);
    page.on("close", () => {
      if (this.closing || this.intentionallyClosingPages.has(page)) return;
      const remainingTabs = this.tabs.openTabs(this.context).length;
      this.onPageClosed?.({ url: page.url(), remainingTabs });
    });
  }

  /** True when the browser is still connected and at least one non-placeholder tab is open. */
  hasOpenTabs(): boolean {
    return Boolean(this.browser?.isConnected()) && this.tabs.openTabs(this.context).length > 0;
  }

  /** True when the browser disconnected without our own `Browser.close()` (e.g. crash or external kill). */
  disconnectedUnexpectedly(): boolean {
    return this.browserDisconnected;
  }

  getConsoleMessages(filter?: string): ConsoleEntry[] {
    return this.telemetry.consoleMessages(filter);
  }

  getNetworkRequests(filter?: string): NetworkEntry[] {
    return this.telemetry.networkRequests(filter);
  }

  listTabs(): Promise<{ index: number; active: boolean; url: string; title: string }[]> {
    return this.tabs.listTabs(this.context, this.page);
  }

  async openTab(url?: string): Promise<void> {
    const opened = await this.tabs.openTab(this.context, this.attached, this.keepsTab, url);
    this.page = opened.page;
    this.cdp = opened.cdp;
  }

  async closeTab(index?: number): Promise<boolean> {
    const res = await this.tabs.closeTab(this.context, this.page, this.attached, this.keepsTab, index, (page) => {
      this.intentionallyClosingPages.add(page);
    });
    if (res.next) {
      this.page = res.next.page;
      this.cdp = res.next.cdp;
    }
    return res.closed;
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

  async observe(): Promise<Page> {
    const left = await this.tabs.leaveClosedTab(this.context, this.page, this.attached, this.keepsTab);
    if (left) {
      this.page = left.page;
      this.cdp = left.cdp;
    }
    for (let i = 0; i < 10; i++) {
      let state: Page | null;
      try {
        await settlePage(this.page, this.pending, (expr, opts) => this.evaluate(expr, opts));
        if (!this.tracksWindows && (await this.tabs.awaitNewTabs(this.context))) {
          await settlePage(this.page, this.pending, (expr, opts) => this.evaluate(expr, opts));
        }
        if (this.compat) await this.evaluate(COMPAT);
        if (this.tracksWindows) await this.evaluate(TRACK_WINDOWS);
        state = await this.evaluate(readState(this.view));
        if (state !== null) {
          state.status = await this.evaluate(STATUS);
          await this.frameRegistry.observe(this.page, state, this.view, this.compat);
          await this.tabs.offerTabs(this.context, this.page, state);
        }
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
      { evaluate: (expr) => this.evaluate(expr), evaluateFor: (node, expr) => this.evaluateFor(node, expr) },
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

  async goto(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: "load" });
  }

  async textLines(): Promise<TextLine[] | null> {
    return (await this.evaluate(readState({ ...this.view, lines: true })))?.lines ?? null;
  }

  async rows(): Promise<string[]> {
    return (await this.evaluate(ROWS)) ?? [];
  }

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

  async sentRequest(): Promise<boolean> {
    return this.sending.any;
  }

  async check(): Promise<PageCheck> {
    return await this.evaluate(PAGE_CHECK);
  }

  async unseen(): Promise<Record<string, number>> {
    return (await this.evaluate(UNSEEN)) ?? {};
  }

  async ignoredWindows(): Promise<string[]> {
    return this.tracksWindows ? ((await this.evaluate(TAKE_WINDOWS)) ?? []) : [];
  }

  async screenshot(): Promise<Buffer> {
    const response = await this.call("Page.captureScreenshot", { format: "png" });
    return Buffer.from(response.data, "base64");
  }

  async screenshotJpeg(quality = 70): Promise<string> {
    const response = await this.call("Page.captureScreenshot", { format: "jpeg", quality });
    return String(response.data ?? "");
  }

  inspectPoint(x: number, y: number): Promise<PointInfo | null> {
    return inspectPoint((expr) => this.evaluate(expr), x, y);
  }

  async close(): Promise<void> {
    this.closing = true;
    if (!this.browser) return;
    if (this.attached) await this.cdp?.detach().catch(() => {});
    await this.browser.close().catch(() => {});
  }
}
