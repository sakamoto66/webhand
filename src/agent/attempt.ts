/** The state of one running attempt, shared by the loop and its parts. */

import type { Recorder } from "../core/metrics.ts";
import {
  type Decision,
  type HistoryEntry,
  MutationUncertain,
  type Page,
  type Plan,
  type Policy,
  PolicyError,
} from "../core/types.ts";
import type { Checklist } from "./checklist.ts";
import type { OnChange } from "./execute.ts";
import { actionsIn } from "./guards.ts";
import { type Actor, type AgentResult, JEV_FAILED, UNCERTAIN } from "./outcomes.ts";

export class Attempt {
  readonly browser: Actor;
  readonly policy: Policy;
  readonly plan: Plan;
  readonly recorder: Recorder;
  readonly number: number;
  readonly history: HistoryEntry[];
  readonly onChange: OnChange;
  readonly signal?: AbortSignal;
  readonly checklist: Checklist | null;
  /** The last observed page. */
  page: Page;
  decisions: number;
  /** Jev's choice of the current step, or null before it chose. */
  decision: Decision | null = null;
  /** Added to the plan's instructions for the rest of the attempt. */
  readonly tacticalHints: string[] = [];
  private readonly started: number;

  constructor(init: {
    browser: Actor;
    policy: Policy;
    plan: Plan;
    recorder: Recorder;
    history: HistoryEntry[];
    onChange: OnChange;
    page: Page;
    decisions: number;
    started: number;
    signal?: AbortSignal;
    checklist?: Checklist | null;
  }) {
    this.browser = init.browser;
    this.policy = init.policy;
    this.plan = init.plan;
    this.recorder = init.recorder;
    this.number = init.plan.attempt ?? 1;
    this.history = init.history;
    this.onChange = init.onChange;
    this.page = init.page;
    this.decisions = init.decisions;
    this.started = init.started;
    this.signal = init.signal;
    this.checklist = init.checklist ?? null;
  }

  throwIfAborted(): void {
    if (!this.signal?.aborted) return;
    throw this.signal.reason instanceof Error ? this.signal.reason : new Error("Session aborted by shutdown");
  }

  activePlan(): Plan {
    if (!this.tacticalHints.length) return this.plan;
    return { ...this.plan, instructions: [...(this.plan.instructions ?? []), ...this.tacticalHints] };
  }

  /** Logs the Jev calls and events gathered since the last flush. */
  flushCalls(): void {
    if (this.signal?.aborted) return;
    this.recorder.flushCalls(this.policy);
    if (this.policy.events?.length) {
      for (const ev of this.policy.events) this.recorder.event(ev.type, { attempt: this.number, ...ev.fields });
      this.policy.events.length = 0;
    }
  }

  finish(outcome: string, detail: string | null = null, extra: Partial<AgentResult> = {}): AgentResult {
    return {
      outcome,
      detail,
      page: this.page,
      actions: actionsIn(this.history, this.number).length,
      decisions: this.decisions,
      elapsed_ms: Math.round(performance.now() - this.started),
      ...(this.checklist ? { checklist: this.checklist.report() } : {}),
      ...extra,
    };
  }

  /** The result for an error that ends the attempt, or null for any other error. */
  failure(error: unknown): AgentResult | null {
    if (error instanceof PolicyError) {
      return this.finish(JEV_FAILED, error.message, error.diagnostic ? { jev: error.diagnostic } : {});
    }
    if (error instanceof MutationUncertain) return this.finish(UNCERTAIN, `mutation uncertain: ${error.message}`);
    return null;
  }
}
