/** Tracks in-flight XHR and fetch requests per page so settle can wait for async rendering. */

import type { BrowserContext, Page as PlaywrightPage, Request } from "playwright-core";

const TRACKED_TYPES = new Set(["xhr", "fetch"]);

function pageOf(request: Request): PlaywrightPage | null {
  try {
    return request.frame().page();
  } catch {
    return null;
  }
}

export class PendingTracker {
  private readonly inflight = new WeakMap<PlaywrightPage, Set<Request>>();
  private readonly pages = new WeakMap<Request, PlaywrightPage>();
  private readonly ignored = new WeakSet<Request>();
  private readonly waiters = new WeakMap<PlaywrightPage, Set<() => void>>();

  /** Watches every tab of the context, new ones included. */
  watch(context: BrowserContext): void {
    context.on("request", (request: Request) => {
      if (!TRACKED_TYPES.has(request.resourceType())) return;
      const page = pageOf(request);
      if (!page) return;
      this.pages.set(request, page);
      let set = this.inflight.get(page);
      if (!set) {
        set = new Set();
        this.inflight.set(page, set);
      }
      set.add(request);
    });

    const finish = (request: Request) => {
      const page = this.pages.get(request) ?? pageOf(request);
      this.pages.delete(request);
      if (!page) return;
      const set = this.inflight.get(page);
      if (!set?.delete(request)) return;
      if (this.count(page) === 0) this.notify(page);
    };

    context.on("requestfinished", finish);
    context.on("requestfailed", finish);
  }

  /** Number of currently tracked in-flight requests on page, excluding ignored ones. */
  count(page: PlaywrightPage): number {
    const set = this.inflight.get(page);
    if (!set) return 0;
    let n = 0;
    for (const req of set) {
      if (!this.ignored.has(req)) n++;
    }
    return n;
  }

  /** Marks all currently in-flight requests on page as ignored (e.g., long-polling / SSE). */
  ignoreCurrent(page: PlaywrightPage): void {
    const set = this.inflight.get(page);
    if (!set) return;
    for (const req of set) this.ignored.add(req);
    if (this.count(page) === 0) this.notify(page);
  }

  /** Waits until count(page) === 0 or monotonic deadline (performance.now()) expires. */
  waitUntilIdle(page: PlaywrightPage, deadline: number): Promise<boolean> {
    if (this.count(page) === 0) return Promise.resolve(true);
    const remaining = deadline - performance.now();
    if (remaining <= 0) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let set = this.waiters.get(page);
      if (!set) {
        set = new Set();
        this.waiters.set(page, set);
      }
      const onIdle = () => {
        clearTimeout(timer);
        set?.delete(onIdle);
        resolve(true);
      };
      const timer = setTimeout(() => {
        set?.delete(onIdle);
        resolve(this.count(page) === 0);
      }, remaining);
      set.add(onIdle);
    });
  }

  private notify(page: PlaywrightPage): void {
    const set = this.waiters.get(page);
    if (!set) return;
    for (const cb of [...set]) cb();
  }
}
