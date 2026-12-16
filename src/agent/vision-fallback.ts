/**
 * Hybrid DOM + Jev Vision fallback inside the agent loop.
 *
 * Triggered ONLY when DOM observation cannot find a target (`NOT_VISIBLE`) or is about to give up (`STUCK`),
 * keeping normal DOM steps zero-vision-cost while handling Canvas, icon-only controls, shadow UIs, and
 * unlabeled elements without sending screenshots to the host LLM.
 */

import { type Action, Decision, type NormalizedBox } from "../core/types.ts";
import type { SiteMemory } from "../storage/memory.ts";
import type { Attempt } from "./attempt.ts";
import { execute } from "./execute.ts";
import { type AgentResult, READ_ONLY } from "./outcomes.ts";
import { type ReadOnly, refusal } from "./readonly.ts";

const MIN_VISIBLE_CONFIDENCE = 0.6;
const MIN_BOX_CONFIDENCE = 0.5;
const MAX_FALLBACKS_PER_URL = 2;

export class VisionFallback {
  private readonly usedPerUrl = new Map<string, number>();
  private readonly missedStates = new Set<string>();

  private stateKey(run: Attempt): string {
    const url = String(run.page.url ?? "");
    const textLen = typeof run.page.text === "string" ? run.page.text.length : 0;
    const actionCount = Array.isArray(run.page.actions) ? run.page.actions.length : 0;
    return `${url}|${textLen}|${actionCount}`;
  }

  canTry(run: Attempt): boolean {
    if (!run.policy.locateBox || !run.browser.screenshotJpeg) return false;
    if (this.missedStates.has(this.stateKey(run))) return false;
    const key = String(run.page.url ?? "");
    return (this.usedPerUrl.get(key) ?? 0) < MAX_FALLBACKS_PER_URL;
  }

  /**
   * Attempts to visually locate and act on the next target using Jev Vision `box`.
   * Returns:
   * - `{ handled: true, result?: AgentResult }` if a visual action ran or was refused by read-only
   * - `{ handled: false }` if Vision could not confidently locate a target (caller continues normal handling)
   */
  async tryLocateAndAct(
    run: Attempt,
    options: { readOnly?: ReadOnly | null; memory?: SiteMemory; wanted?: string | null; screenshots?: boolean },
  ): Promise<{ handled: boolean; result?: AgentResult }> {
    if (!this.canTry(run)) return { handled: false };
    const key = String(run.page.url ?? "");
    this.usedPerUrl.set(key, (this.usedPerUrl.get(key) ?? 0) + 1);

    const plan = run.activePlan();
    const stepHint = (plan.items ?? []).map((item) => `${item.id}. ${item.what}`).join(" | ");
    const targetDesc = options.wanted
      ? `${options.wanted} for goal: ${plan.goal}`
      : `Next UI control needed for goal: ${plan.goal}`;

    const landmarks = options.memory?.landmarks(run.page.url) ?? [];
    const context: Record<string, unknown> = {
      goal: plan.goal,
      ...(stepHint ? { steps: stepHint } : {}),
      ...(landmarks.length ? { known_visual_landmarks: landmarks } : {}),
    };

    const jpeg = await run.browser.screenshotJpeg?.(70);
    run.throwIfAborted();
    if (!jpeg || !run.policy.locateBox) return { handled: false };

    const located = await run.policy.locateBox(jpeg, targetDesc, context);
    run.throwIfAborted();
    run.flushCalls();
    run.recorder.event("vision_fallback", {
      attempt: run.number,
      visible: located.visible,
      confidence: located.confidence,
      found: Boolean(located.box),
    });

    if (located.visible < MIN_VISIBLE_CONFIDENCE || !located.box || located.confidence < MIN_BOX_CONFIDENCE) {
      this.missedStates.add(this.stateKey(run));
      return { handled: false };
    }

    const box: NormalizedBox = located.box;
    const w = typeof run.page.w === "number" && run.page.w > 0 ? run.page.w : 1280;
    const h = typeof run.page.h === "number" && run.page.h > 0 ? run.page.h : 720;
    const cx = Math.round(((box.left + box.right) / 2) * w);
    const cy = Math.round(((box.top + box.bottom) / 2) * h);

    // Inspect underlying DOM element at point (if any) to enforce read-only safety!
    const pointInfo = run.browser.inspectPoint ? await run.browser.inspectPoint(cx, cy).catch(() => null) : null;
    run.throwIfAborted();
    const label = pointInfo?.label || options.wanted || `visual(${cx},${cy})`;
    const change = pointInfo?.change ?? (pointInfo?.tag === "a" ? null : "visual");

    const action: Action = {
      kind: "click_box",
      label,
      box,
      x: cx,
      y: cy,
      ...(change ? { change } : {}),
    };

    if (options.readOnly) {
      const why = refusal(action, options.readOnly);
      if (why) {
        run.recorder.event("read_only_refused", { attempt: run.number, kind: action.kind, target: label });
        return { handled: true, result: run.finish(READ_ONLY, `read-only: ${why}`) };
      }
    }

    const decision = new Decision("CLICK", action, { confidence: located.confidence });
    run.decision = decision;
    run.page = await execute(run.browser, run.page, decision, run.history, run.recorder, {
      decidedBy: `${run.policy.name}:vision`,
      attempt: run.number,
      onChange: run.onChange,
      values: [...plan.values, ...(plan.files ?? [])],
      memory: options.memory,
      screenshots: options.screenshots,
    });
    run.throwIfAborted();

    const ran = run.history[run.history.length - 1];
    if (ran?.page_changed && options.memory) {
      options.memory.recordLandmark(run.page.url, label, box);
    }
    return { handled: true };
  }
}
