/**
 * Actions run inside a child frame by script, for an engine in compat mode (Obscura), where input at viewport
 * coordinates does not reach the frame.
 */

import { type Action, MutationUncertain } from "../../core/types.ts";
import type { ActionContext } from "./context.ts";

export async function frameClick(ctx: ActionContext, action: Action): Promise<void> {
  const ok = await ctx.evaluateFor(
    action.node,
    `((node) => {
      const e = window.__browserLab?.nodes.get(node);
      if (!e?.isConnected) return false;
      e.focus?.();
      e.click();
      return true;
    })(${JSON.stringify(action.node)})`,
  );
  if (ok !== true) throw new MutationUncertain("Frame click target was not confirmed");
}

export async function frameFill(ctx: ActionContext, action: Action, text: string | null): Promise<void> {
  if (text === null) throw new MutationUncertain("Field was focused without text");
  const ok = await ctx.evaluateFor(
    action.node,
    `((node, value) => {
      const e = window.__browserLab?.nodes.get(node);
      if (!e?.isConnected) return false;
      e.focus?.();
      if (e.isContentEditable) {
        e.textContent = value;
      } else {
        const proto = e.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(e, value);
        else e.value = value;
      }
      e.dispatchEvent(new Event("input", { bubbles: true }));
      e.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })(${JSON.stringify(action.node)}, ${JSON.stringify(text)})`,
  );
  if (ok !== true) throw new MutationUncertain("Frame fill target was not confirmed");
}

export async function frameHover(ctx: ActionContext, action: Action): Promise<void> {
  const ok = await ctx.evaluateFor(
    action.node,
    `((node) => {
      const e = window.__browserLab?.nodes.get(node);
      if (!e?.isConnected) return false;
      e.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      e.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      return true;
    })(${JSON.stringify(action.node)})`,
  );
  if (ok !== true) throw new MutationUncertain("Frame hover target was not confirmed");
}
