/** Gives a file to a file input. */

import { existsSync } from "node:fs";
import type { ElementHandle } from "playwright-core";
import { type Action, MutationUncertain, PolicyError, StalePage } from "../../core/types.ts";
import { frameOf } from "../frames.ts";
import { RESOLVE_TARGET } from "../scripts/index.ts";
import type { ActionContext } from "./context.ts";

export async function uploadFile(ctx: ActionContext, action: Action, path: string | null): Promise<void> {
  if (path === null) throw new PolicyError("No file was chosen for the upload");
  if (!existsSync(path)) throw new MutationUncertain("The file to upload is gone");
  if (!action.hidden) {
    const found = (await ctx.evaluateFor(action.node, `${RESOLVE_TARGET}(${JSON.stringify(action)})`)) as {
      reason?: string;
    } | null;
    if (found === null || (found.reason && found.reason !== "covered" && found.reason !== "outside")) {
      throw new StalePage(`Target is ${found?.reason ?? "gone"}`, [`target_${found?.reason ?? "gone"}`]);
    }
  }
  const no = frameOf(action.node);
  const frame = no === 0 ? ctx.page.mainFrame() : ctx.frames.get(no);
  if (!frame || frame.isDetached()) throw new StalePage("Target changed", ["target_gone"]);
  const handle = await frame.evaluateHandle(`window.__browserLab.nodes.get(${JSON.stringify(action.node)}) ?? null`);
  const element = handle.asElement() as ElementHandle | null;
  try {
    if (!element) throw new StalePage("Target changed", ["target_gone"]);
    await element.setInputFiles(path);
  } catch (error) {
    if (error instanceof StalePage) throw error;
    throw new MutationUncertain("The upload was interrupted");
  } finally {
    await handle.dispose().catch(() => {});
  }
}
