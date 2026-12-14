/**
 * `browser_act` / `webhand act`: single-shot DOM or Jev Vision (`visual_target`) action override.
 * Preserves freshness checking, read-only refusal, MutationUncertain safety, and optional `resume` back to Jev.
 */

import * as agent from "../agent/index.ts";
import * as readonly from "../agent/readonly.ts";
import { CliExit, OK, STALE, UNCERTAIN } from "../commands/context.ts";
import { Recorder } from "../core/metrics.ts";
import { type Action, Decision, MutationUncertain, StalePage } from "../core/types.ts";
import { actionSpace, resolve as resolveDomAction } from "../policies/base.ts";
import { JevPolicy } from "../policies/jev.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import * as session from "../storage/session.ts";
import { executeDo } from "./do.ts";
import {
  attachDriver,
  compactElements,
  compactPageText,
  createPolicy,
  loggable,
  recordFindings,
  requireActiveSession,
  validateUploadPath,
} from "./runtime.ts";
import type { ActInput, ActResult } from "./types.ts";

const ACTION_TO_OP: Record<string, string> = {
  click: "CLICK",
  fill: "TYPE_TEXT",
  select: "SELECT",
  upload: "UPLOAD_FILE",
};

export async function executeAct(input: ActInput): Promise<ActResult> {
  const state = requireActiveSession(input.session);
  const sid = session.id();
  const { driver, release } = await attachDriver(state, null, state.view);
  const recorder = new Recorder(state.log);
  const memory = memoryEnabled() ? new SiteMemory(undefined, memoryUseEnabled()) : undefined;

  let summary: string = input.action;
  try {
    if (input.action === "navigate") {
      if (!input.url?.trim()) throw new CliExit('`url` is required for action="navigate".');
      if (!driver.goto) throw new CliExit("Current driver does not support navigation.");
      await driver.goto(input.url.trim());
      state.page = await driver.observe();
      summary = `NAVIGATE ${input.url.trim()}`;
    } else {
      if (!state.page) state.page = await driver.observe();
      let decision: Decision;

      if (input.visual_target && (input.action === "click" || input.action === "fill")) {
        if (!driver.screenshotJpeg) throw new CliExit("Engine does not support JPEG screenshots for visual_target.");
        const policy = createPolicy();
        try {
          if (!policy.locateBox) throw new CliExit("Active policy does not support visual box grounding.");
          const jpeg = await driver.screenshotJpeg(70);
          const located = await policy.locateBox(jpeg, input.visual_target);
          recorder.flushCalls(policy);
          if (!located.box || located.visible < 0.5) {
            throw new CliExit(
              `Visual target not found on screen: "${input.visual_target}" (visible=${located.visible.toFixed(2)})`,
            );
          }
          const w = typeof state.page.w === "number" && state.page.w > 0 ? state.page.w : 1280;
          const h = typeof state.page.h === "number" && state.page.h > 0 ? state.page.h : 720;
          const cx = Math.round(((located.box.left + located.box.right) / 2) * w);
          const cy = Math.round(((located.box.top + located.box.bottom) / 2) * h);
          const pointInfo = driver.inspectPoint ? await driver.inspectPoint(cx, cy).catch(() => null) : null;
          const change = pointInfo?.change ?? (pointInfo?.tag === "a" ? null : "visual");
          const kind = input.action === "fill" ? "fill_box" : "click_box";
          const actionObj: Action = {
            kind,
            label: input.visual_target,
            box: located.box,
            x: cx,
            y: cy,
            ...(change ? { change } : {}),
          };
          const ro = readonly.inForce(state);
          if (ro) {
            const refused = readonly.refusal(actionObj, ro);
            if (refused) throw new CliExit(`read-only: ${refused}`);
          }
          decision = new Decision(input.action === "fill" ? "TYPE_TEXT" : "CLICK", actionObj, {
            confidence: located.confidence,
            text: input.action === "fill" ? (input.text ?? "") : null,
          });
          summary = `${kind.toUpperCase()} "${input.visual_target}" @(${cx},${cy})`;
          if (memory) memory.recordLandmark(state.page.url, input.visual_target, located.box);
        } finally {
          if (policy instanceof JevPolicy) await policy.close();
          else await policy.close?.();
        }
      } else if (input.action === "scroll") {
        const dir = input.direction === "up" ? "UP" : "DOWN";
        const defaultOp = `SCROLL_${dir}`;
        const [, , controls] = actionSpace(state.page.actions ?? []);
        let op = defaultOp;
        if (input.target) {
          const raw = String(input.target).trim().toUpperCase();
          if (controls.has(raw)) {
            op = raw;
          } else {
            const areaNum = raw.replace(/^SCROLL_AREA_/, "").replace(/_(UP|DOWN)$/, "");
            const areaOp = `SCROLL_AREA_${areaNum}_${dir}`;
            op = controls.has(areaOp) ? areaOp : raw;
          }
        } else if (!controls.has(defaultOp)) {
          const areaOps = [...controls.keys()].filter((k) => /^SCROLL_AREA_\d+_/.test(k) && k.endsWith(`_${dir}`));
          if (areaOps.length === 1) {
            op = areaOps[0];
          } else if (areaOps.length > 1) {
            throw new CliExit(`Page cannot scroll directly; pass target area (${areaOps.join(", ")}).`);
          }
        }
        decision = resolveDomAction(state.page, op, null);
        summary = op;
      } else if (input.action === "wait") {
        decision = resolveDomAction(state.page, "WAIT", null);
        summary = "WAIT";
      } else if (input.action === "press") {
        const key = input.key?.trim() || "Enter";
        decision = new Decision("PRESS", { kind: "press", key, label: key });
        summary = `PRESS ${key}`;
      } else if (input.action === "tab") {
        const tabNum = input.tab ?? (input.target ? Number(input.target) : NaN);
        if (!Number.isInteger(tabNum) || tabNum < 1)
          throw new CliExit('`tab` (1-based index) is required for action="tab".');
        decision = resolveDomAction(state.page, `TAB_${tabNum}`, null);
        summary = `TAB_${tabNum}`;
      } else {
        const op = ACTION_TO_OP[input.action];
        if (!op) throw new CliExit(`Unsupported action: ${input.action}`);
        if (!input.target)
          throw new CliExit(`\`target\` (or \`visual_target\`) is required for action="${input.action}".`);
        const [, targets] = actionSpace(state.page.actions ?? []);
        if (!targets.get(op)?.has(input.target)) {
          throw new CliExit(
            `Target ${input.target} is not valid for ${op}. Run browser_read(mode="elements") to see current indices.`,
          );
        }
        decision = resolveDomAction(state.page, op, input.target);
        if (input.action === "fill") decision.text = input.text ?? "";
        if (input.action === "upload") {
          if (!input.file) throw new CliExit('`file` path is required for action="upload".');
          decision.text = validateUploadPath(input.file);
        }
        const ro = readonly.inForce(state);
        if (ro && decision.action) {
          const refused = readonly.refusal(decision.action, ro);
          if (refused) throw new CliExit(`read-only: ${refused}`);
        }
        summary = `${op} ${input.target}`;
      }

      if (decision.action?.offscreen) {
        const { intoView } = await import("../agent/execute.ts");
        const moved = await intoView(driver, state.page, decision, recorder, state.plan.attempt ?? 1);
        state.page = moved.page;
        decision = moved.decision;
      }

      state.page = await agent.execute(driver, state.page, decision, state.history, recorder, {
        decidedBy: "host",
        attempt: state.plan.attempt ?? 1,
        values: loggable(state.plan),
        memory,
      });
      state.ran = true;
      recordFindings(state, driver, recorder);
    }

    session.save(state);
  } catch (error) {
    if (error instanceof StalePage) {
      state.page = await driver.observe().catch(() => state.page);
      session.save(state);
      return {
        session: sid,
        ok: false,
        stale: true,
        action_summary: summary,
        url: String(state.page?.url ?? ""),
        title: String(state.page?.title ?? ""),
        text: compactPageText(state.page),
        elements: compactElements(state.page).items,
        exit_code: STALE,
      };
    }
    if (error instanceof MutationUncertain) {
      return {
        session: sid,
        ok: false,
        uncertain: true,
        action_summary: summary,
        url: String(state.page?.url ?? ""),
        title: String(state.page?.title ?? ""),
        text: error.message,
        exit_code: UNCERTAIN,
      };
    }
    throw error;
  } finally {
    recorder.close();
    await release();
  }

  const out: ActResult = {
    session: sid,
    ok: true,
    action_summary: summary,
    url: String(state.page?.url ?? ""),
    title: String(state.page?.title ?? ""),
    text: compactPageText(state.page),
    elements: compactElements(state.page).items,
    exit_code: OK,
  };

  if (input.resume) {
    out.resumed = await executeDo({ session: sid });
    out.exit_code = out.resumed.exit_code;
  }

  return out;
}
