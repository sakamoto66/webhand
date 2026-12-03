/**
 * v2 iframe support: elements inside frames are observed in place, one snapshot per visible frame.
 * A node id encodes its frame: frame number * FRAME_BASE + the frame's own snapshot id (main page is 0).
 * The number is kept in the frame's own document, so a later command (another process) finds the same frame by it.
 */

import type { Frame, Page as PlaywrightPage } from "playwright-core";
import { type Action, type Page, StalePage } from "../core/types.ts";
import { COMPAT, MIN_FRAME_SIDE } from "./scripts/index.ts";
import { readState, type ViewChoice } from "./snapshot.ts";

const FRAME_BASE = 1_000_000;
const MAX_FRAMES = 8;
const FRAME_TEXT_LIMIT = 1500;
const FRAME_NO_TIMEOUT_MS = 1000;
const READ_FRAME_NO = "window.__browserLab?.frameNo ?? null";

export function frameOf(node: unknown): number {
  return Number.isInteger(node) ? Math.floor((node as number) / FRAME_BASE) : 0;
}

const seedFrame = (no: number) =>
  `(() => { const c = (window.__browserLab ||= {ids: new WeakMap(), nodes: new Map(), next: 1}); ` +
  `c.frameNo = ${no}; if (c.next < ${no * FRAME_BASE}) c.next = ${no * FRAME_BASE}; })()`;

/** The number the frame's document holds; null when it has none or does not answer. */
async function documentNo(frame: Frame): Promise<number | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, FRAME_NO_TIMEOUT_MS, null);
  });
  const no = await Promise.race([frame.evaluate(READ_FRAME_NO).catch(() => null), timeout]);
  clearTimeout(timer);
  return Number.isInteger(no) && (no as number) > 0 ? (no as number) : null;
}

const childFrames = (page: PlaywrightPage) => {
  const main = page.mainFrame();
  return page.frames().filter((f) => f !== main && !f.isDetached());
};

export class FrameRegistry {
  private readonly frameNos = new Map<Frame, number>();
  private readonly framesByNo = new Map<number, Frame>();

  private remember(frame: Frame, no: number): number {
    this.frameNos.set(frame, no);
    this.framesByNo.set(no, frame);
    return no;
  }

  /**
   * The frame's number: the one its document holds, else the one this process gave the frame, else the smallest
   * that no frame's document holds and this process has not given out.
   */
  private frameNo(frame: Frame, held: Map<Frame, number | null>): number {
    const taken = new Set(held.values());
    const own = held.get(frame) ?? this.frameNos.get(frame);
    if (own !== undefined && (held.get(frame) === own || !taken.has(own))) return this.remember(frame, own);
    let no = 1;
    while (taken.has(no) || this.framesByNo.has(no)) no++;
    held.set(frame, no);
    return this.remember(frame, no);
  }

  /** The page's frame of this number, also when another process numbered it. */
  private async find(page: PlaywrightPage, no: number): Promise<Frame | undefined> {
    const known = this.framesByNo.get(no);
    if (known && !known.isDetached() && known.page() === page) return known;
    const frames = childFrames(page);
    const held = await Promise.all(frames.map(documentNo));
    const matches = frames.filter((_, i) => held[i] === no);
    // Two documents with one number cannot be told apart: neither is used.
    const [match] = matches;
    if (!match || matches.length > 1) return undefined;
    this.remember(match, no);
    return match;
  }

  /** The frame evaluateFor last used for this number. */
  get(no: number): Frame | undefined {
    return this.framesByNo.get(no);
  }

  /** Evaluates in the frame the node belongs to. Null when that frame is gone. */
  async evaluateFor(
    page: PlaywrightPage,
    node: unknown,
    expression: string,
    // biome-ignore lint/suspicious/noExplicitAny: page values are untyped JSON.
    evalMain: (expression: string) => Promise<any>,
    // biome-ignore lint/suspicious/noExplicitAny: page values are untyped JSON.
  ): Promise<any> {
    const no = frameOf(node);
    if (no === 0) return evalMain(expression);
    const frame = await this.find(page, no);
    if (!frame) return null;
    try {
      return (await frame.evaluate(expression)) ?? null;
    } catch {
      throw new StalePage("Document changed during evaluation");
    }
  }

  /** Where a frame's own viewport starts, in the main page's viewport; null when it has no size. */
  async offset(frame: Frame): Promise<{ x: number; y: number } | null> {
    const element = await frame.frameElement().catch(() => null);
    if (element) {
      try {
        const box = await element.boundingBox();
        if (!box || box.width < MIN_FRAME_SIDE || box.height < MIN_FRAME_SIDE) return null;
        const [left, top] = await element.evaluate((e) => [(e as Element).clientLeft, (e as Element).clientTop]);
        return { x: box.x + left, y: box.y + top };
      } catch {
        return null;
      } finally {
        await element.dispose().catch(() => {});
      }
    }
    const parent = frame.parentFrame();
    if (!parent || parent.isDetached()) return null;
    const url = frame.url();
    try {
      return await parent.evaluate(
        ([targetUrl, minSide]) => {
          const frames = [...document.querySelectorAll("iframe,frame")];
          const visible = frames.filter((f) => {
            const r = f.getBoundingClientRect();
            return r.width >= minSide && r.height >= minSide;
          });
          const match =
            visible.find((f) => {
              try {
                return (f as HTMLIFrameElement).contentWindow?.location?.href === targetUrl;
              } catch {
                return false;
              }
            }) ??
            visible.find((f) => {
              const src = f.getAttribute("src");
              if (!src) return false;
              try {
                return new URL(src, document.baseURI).href === targetUrl;
              } catch {
                return false;
              }
            }) ??
            (visible.length === 1 ? visible[0] : null);
          if (!match) return null;
          const r = match.getBoundingClientRect();
          return { x: r.x + match.clientLeft, y: r.y + match.clientTop };
        },
        [url, MIN_FRAME_SIDE] as const,
      );
    } catch {
      return null;
    }
  }

  /** Reads one frame: seeds it, observes it, and says whether it sits directly in the main frame. */
  private async readFrame(
    frame: Frame,
    main: Frame,
    view: ViewChoice | null,
    compat: boolean,
    held: Map<Frame, number | null>,
  ): Promise<{ no: number; inner: Page; direct: boolean } | { skip: string }> {
    try {
      if (!(await this.offset(frame))) return { skip: "no_size" };
      const no = this.frameNo(frame, held);
      await frame.evaluate(seedFrame(no));
      if (compat) await frame.evaluate(COMPAT);
      const inner = (await frame.evaluate(readState(view))) as Page | null;
      if (!inner) return { skip: "no_page" };
      return { no, inner, direct: frame.parentFrame() === main };
    } catch {
      return { skip: "error" };
    }
  }

  /** v2: appends elements of visible frames to the page's own actions, before scroll and wait controls. */
  async observe(page: PlaywrightPage, state: Page, view: ViewChoice | null, compat: boolean): Promise<void> {
    if (!view?.whole) return;
    const main = page.mainFrame();
    const frames = childFrames(page);
    // Every number already in use is read first, so a frame earlier in the page does not take a later one's.
    const held = new Map(await Promise.all(frames.map(async (f) => [f, await documentNo(f)] as const)));
    const added: Action[] = [];
    const keys: Record<string, unknown> = {};
    const markers: Record<string, unknown> = {};
    const skipped: Record<string, number> = {};
    const skip = (reason: string) => {
      skipped[reason] = (skipped[reason] ?? 0) + 1;
    };
    let direct = 0;
    for (const frame of frames) {
      if (Object.keys(keys).length >= MAX_FRAMES) {
        skip("over_limit");
        continue;
      }
      const read = await this.readFrame(frame, main, view, compat, held);
      if ("skip" in read) {
        skip(read.skip);
        continue;
      }
      const { no, inner } = read;
      keys[String(no)] = inner.page_key;
      markers[String(no)] = inner.marker;
      Object.assign(state.guards, inner.guards);
      for (const action of inner.actions) {
        if (["scroll", "wait", "tab"].includes(action.kind)) continue;
        added.push({ ...action, frame: no, region: `frame_${no}` });
      }
      const text = String(inner.text ?? "")
        .trim()
        .slice(0, FRAME_TEXT_LIMIT);
      if (text) state.text = `${state.text}\n[frame ${no}] ${text}`;
      if (read.direct) direct++;
    }
    if (frames.length) {
      state.frames_log = { found: frames.length, read: Object.keys(keys).length, elements: added.length, skipped };
    }
    if (!added.length && !Object.keys(keys).length) return;
    state.frame_keys = keys;
    state.frame_markers = markers;
    const at = state.actions.findIndex((a: Action) => ["scroll", "wait"].includes(a.kind));
    state.actions.splice(at < 0 ? state.actions.length : at, 0, ...added);
    let n = 0;
    for (const action of state.actions) if (/^e\d+$/.test(action.id)) action.id = `e${++n}`;
    if (state.status?.unseen) state.status.unseen.frames = Math.max(0, state.status.unseen.frames - direct);
  }
}
