/** Per-kind action execution handlers (wait, tab, reveal, upload, scroll, select, hover, click, fill). */

import { sleep } from "../../core/format.ts";
import { type Action, MutationUncertain, type Page, PolicyError, StalePage } from "../../core/types.ts";
import { frameOf } from "../frames.ts";
import { IS_FOCUSED, REVEAL, SELECT_OPTION } from "../scripts/index.ts";
import { scrollElementExpression } from "../scroll-element.ts";
import type { ActionContext } from "./context.ts";
import { frameClick, frameFill, frameHover } from "./in-frame.ts";
import { type ClickPoint, resolveClickTarget } from "./target.ts";
import { uploadFile } from "./upload.ts";

export type { ActionContext } from "./context.ts";

interface ActionHandler {
  /** If true, errors thrown during run() are wrapped in MutationUncertain (never retried). */
  mutates?: boolean;
  /** If true, resolves viewport click coordinates before calling run(). */
  needsTarget?: boolean;
  /** Runs after run() succeeded. Its errors are not wrapped. */
  afterRun?(ctx: ActionContext): Promise<void>;
  run(ctx: ActionContext, action: Action, page: Page, text: string | null, point: ClickPoint | null): Promise<void>;
}

async function click(ctx: ActionContext, x: number, y: number): Promise<void> {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await ctx.call("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
}

async function replaceText(ctx: ActionContext, text: string | null): Promise<void> {
  if (text === null) throw new MutationUncertain("Field was focused without text");
  const modifiers = process.platform === "darwin" ? 4 : 2;
  const key = { key: "a", code: "KeyA", modifiers };
  await ctx.call("Input.dispatchKeyEvent", { type: "keyDown", commands: ["selectAll"], ...key });
  await ctx.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  await ctx.call("Input.insertText", { text });
}

async function selectOption(ctx: ActionContext, action: Action): Promise<void> {
  if (frameOf(action.node) !== 0) {
    const done = await ctx.evaluateFor(action.node, `${SELECT_OPTION}(${JSON.stringify(action)})`);
    if (done !== true) throw new MutationUncertain("Dropdown change was not confirmed");
    return;
  }
  const response = await ctx.call("Runtime.evaluate", {
    expression: `${SELECT_OPTION}(${JSON.stringify(action)})`,
    returnByValue: true,
  });
  if (response?.result?.value !== true) throw new MutationUncertain("Dropdown change was not confirmed");
}

const ACTION_HANDLERS: Record<string, ActionHandler> = {
  wait: {
    async run() {
      await sleep(100);
    },
  },
  tab: {
    async run(ctx, action, page) {
      await ctx.switchTab(action, page);
    },
  },
  reveal: {
    async run(ctx, action) {
      const found = await ctx.evaluateFor(action.node, `${REVEAL}(${JSON.stringify(action.node)})`);
      if (!found) throw new StalePage("Target changed", ["target_gone"]);
    },
  },
  upload: {
    async run(ctx, action, _page, text) {
      await uploadFile(ctx, action, text);
    },
  },
  scroll: {
    mutates: true,
    async run(ctx, action) {
      await ctx.call("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: 550,
        y: 650,
        deltaX: 0,
        deltaY: action.delta,
      });
    },
  },
  scroll_element: {
    mutates: true,
    async run(ctx, action) {
      let result: unknown;
      try {
        result = await ctx.evaluateFor(action.node, scrollElementExpression(action));
      } catch {
        throw new MutationUncertain("Nested scroll was interrupted");
      }
      if (result === "stale") throw new StalePage("Nested scroll target changed since observation", ["scroll_target"]);
      if (result !== true) throw new MutationUncertain("Nested scroll was not confirmed");
    },
  },
  select: {
    mutates: true,
    needsTarget: true,
    async run(ctx, action) {
      await selectOption(ctx, action);
    },
  },
  hover: {
    mutates: true,
    needsTarget: true,
    async run(ctx, action, _page, _text, point) {
      if (ctx.compat && frameOf(action.node) !== 0) {
        await frameHover(ctx, action);
        await sleep(150);
        return;
      }
      const { x, y } = point as ClickPoint;
      await ctx.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await sleep(150);
    },
  },
  click: {
    mutates: true,
    needsTarget: true,
    async afterRun(ctx) {
      await ctx.downloads.collect();
    },
    async run(ctx, action, _page, _text, point) {
      if (ctx.compat && frameOf(action.node) !== 0) {
        await frameClick(ctx, action);
        return;
      }
      const { x, y } = point as ClickPoint;
      await click(ctx, x, y);
    },
  },
  fill: {
    mutates: true,
    needsTarget: true,
    async run(ctx, action, _page, text, point) {
      if (ctx.compat && frameOf(action.node) !== 0) {
        await frameFill(ctx, action, text);
        return;
      }
      const { x, y, widget } = point as ClickPoint;
      await click(ctx, x, y);
      if (widget) {
        await sleep(50);
        const focused = await ctx.evaluateFor(action.node, `${IS_FOCUSED}(${JSON.stringify(action.node)})`);
        if (focused !== true) throw new MutationUncertain("Editor did not receive focus after click");
      }
      await replaceText(ctx, text);
    },
  },
};

export async function dispatchAction(
  ctx: ActionContext,
  action: Action,
  page: Page,
  text: string | null,
): Promise<void> {
  const kind = String(action.kind);
  const handler = ACTION_HANDLERS[kind];
  // The page script, the tabs and the scans only make the kinds above.
  if (!handler) throw new PolicyError(`Unknown action kind ${kind}`);
  const point = handler.needsTarget ? await resolveClickTarget(ctx, action) : null;
  if (!handler.mutates) {
    await handler.run(ctx, action, page, text, point);
    return;
  }
  try {
    await handler.run(ctx, action, page, text, point);
  } catch (error) {
    if (error instanceof MutationUncertain) throw error;
    if (kind === "scroll_element" && error instanceof StalePage) throw error;
    throw new MutationUncertain(`${kind} was interrupted`);
  }
  await handler.afterRun?.(ctx);
}
