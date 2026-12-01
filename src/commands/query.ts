/**
 * The `query` command: read-only one-shot execution (start read-only -> Jev run with self-verify and
 * tactical recovery -> compact structured extraction or Jev-selected answer blocks -> automatic finish on GOAL_REPORTED
 * (blocked, not done, when no block matched the question).
 */

import * as agent from "../agent/index.ts";
import { Budget, runAgent } from "../agent/index.ts";
import { inForce } from "../agent/readonly.ts";
import type { Args } from "../args.ts";
import { Recorder } from "../core/metrics.ts";
import type { Policy } from "../core/types.ts";
import {
  build as buildExtract,
  KINDS as EXTRACT_KINDS,
  type Kind as ExtractKind,
  type Raw as ExtractRaw,
  expression as extractExpression,
  format as formatExtract,
} from "../extract/index.ts";
import type { Driver } from "../ipc/remote.ts";
import { DEFAULT_MAX_ITEMS, formatDrilldown, textBlocks } from "../scans/drilldown.ts";
import { memoryEnabled, memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import * as session from "../storage/session.ts";
import { CliExit, deps, FAILED, OK, print } from "./context.ts";
import { runDrilldown } from "./drilldown.ts";
import { commandFinish } from "./finish.ts";
import { autonomyOptions, idOption, moreOption, valueOption } from "./options.ts";
import { report } from "./report.ts";
import { attach, browserView } from "./shared.ts";
import { startSession } from "./start.ts";
import type { CommandDef } from "./types.ts";

const DEFAULT_ATTEMPTS = 3;

async function produceCompactAnswer(
  args: Args,
  state: session.State,
  browser: Driver,
  policy: Policy,
  recorder: Recorder,
): Promise<boolean> {
  // 1. Optional list-to-detail drilldown.
  if (args.drilldown_match || args.drilldown_link_text || args.fields) {
    const fields = args.fields
      ? String(args.fields)
          .split(",")
          .map((f) => f.trim())
          .filter(Boolean)
      : null;
    const result = await runDrilldown(state, browser, policy, recorder, {
      match: args.drilldown_match ?? null,
      linkText: args.drilldown_link_text ?? null,
      fields,
      maxItems: args.max_items ?? DEFAULT_MAX_ITEMS,
      more: args.more ?? null,
    });
    print(formatDrilldown(result, "json"));
    return true;
  }

  // 2. Optional structured page extraction (table/list/link/fields/text).
  if (args.extract_kind) {
    const kind = args.extract_kind as ExtractKind;
    const raw = (await browser.evaluate(extractExpression(kind, null))) as ExtractRaw;
    const extraction = buildExtract(kind, raw, {
      columns: null,
      index: null,
      expectCount: null,
      within: null,
      rows: "raw",
    });
    print(formatExtract(extraction, "json"));
    return true;
  }

  // 3. Default compact answer: parallel Jev block selection for --answer-for (or goal) instead of full page dump.
  const queryText = String(args.answer_for || state.plan.goal);
  const blocks = textBlocks(state.page);
  const snippet = String(state.page.text ?? "").slice(0, 1500);
  if (blocks.length > 1 && policy.selectBlocks) {
    const matchedKeys = await policy.selectBlocks(state.page, state.plan, queryText, blocks);
    for (const call of policy.calls) recorder.call(call);
    policy.calls.length = 0;
    const matched = blocks.filter((b) => matchedKeys.has(b.key)).map((b) => b.text);
    if (matched.length) {
      print(`QUERY ANSWER (${state.page.url}):\n${matched.join("\n---\n")}`);
      return true;
    }
    print(`QUERY NO ANSWER (${state.page.url}): no block of the page matched the question`);
    print(`The start of the page text, not an answer:\n${snippet}`);
    return false;
  }
  print(`QUERY ANSWER (${state.page.url}):\n${snippet}`);
  return true;
}

async function commandQuery(args: Args): Promise<number> {
  if (args.extract_kind && !EXTRACT_KINDS.includes(args.extract_kind as ExtractKind)) {
    throw new CliExit(`Unknown --extract-kind ${JSON.stringify(args.extract_kind)}`);
  }
  const startArgs: Args = {
    ...args,
    read_only: true,
    explore: false,
    allow_domain: [],
    max_total_actions: null,
    file: [],
    download_dir: null,
    batch: null,
    compare: null,
    collect: null,
    more: null,
    recover: true,
    service: null,
    runbook: null,
    param: [],
    allow_draft: false,
    focus: [],
    skip: [],
    read: [],
    allow_control: [],
    har: null,
    headed: false,
    chrome: process.env.WEBHAND_CHROME ?? "auto",
    engine: process.env.WEBHAND_ENGINE ?? "auto",
    max_attempts: DEFAULT_ATTEMPTS,
    max_actions: Budget.MAX_ACTIONS,
    max_decisions: Budget.MAX_DECISIONS,
  };
  const { state } = await startSession(startArgs);
  const policy = deps.policy();
  const browser = await attach(state, null, browserView(state));
  const recorder = new Recorder(state.log);
  let result: agent.AgentResult;
  let answered = false;
  try {
    state.attempt_unused = false;
    result = await runAgent(browser, policy, state.plan, recorder, new Budget(state.max_actions, state.max_decisions), {
      history: state.history,
      readOnly: inForce(state),
      page: state.page,
      decisions: state.attempt_decisions,
      memory: memoryEnabled() ? new SiteMemory(undefined, memoryUseEnabled()) : undefined,
      onChange: (page) => {
        state.page = page;
        session.save(state);
      },
      onDecision: (count) => {
        state.attempt_decisions = count;
        state.decisions += 1;
      },
    });
    state.page = result.page;
    state.outcome = result.outcome;
    recorder.event("escalation", {
      reason: result.outcome,
      attempt: state.plan.attempt,
      detail: result.detail,
      ...(result.jev ? { jev: result.jev } : {}),
    });
    session.save(state);

    if (result.outcome === agent.GOAL_REPORTED) {
      answered = await produceCompactAnswer(args, state, browser, policy, recorder);
    }
  } finally {
    await browser.close();
    recorder.close();
    await policy.close?.();
  }

  if (result.outcome === agent.GOAL_REPORTED) {
    if (!answered) {
      await commandFinish({ id: args.id, status: "blocked", reason: "query found no answer on the page" });
      return FAILED;
    }
    await commandFinish({ id: args.id, status: "done", reason: "read-only query completed" });
    return OK;
  }

  const code = report(state, result);
  session.save(state);
  return code;
}

export const queryCommand: CommandDef = {
  name: "query",
  session: "required",
  spec: () => ({
    help: "Read-only one-shot query: start read-only, run Jev with autonomy, extract compact answer, and auto-finish",
    options: [
      idOption(),
      { name: "goal", type: "string" },
      { name: "url", type: "string" },
      { name: "step", type: "string", multiple: true, help: "A plan step" },
      valueOption("Text Jev may type"),
      ...autonomyOptions().filter((o) => o.name === "expect"),
      {
        name: "answer-for",
        type: "string",
        metavar: "QUERY",
        help: "Select only page text blocks relevant to this question instead of dumping full page text",
      },
      {
        name: "extract-kind",
        type: "string",
        choices: [...EXTRACT_KINDS],
        help: "After GOAL_REPORTED, run structured extract of this kind (table, list, link, fields, text)",
      },
      {
        name: "drilldown-match",
        type: "string",
        metavar: "CONDITION",
        help: "After GOAL_REPORTED, filter list rows by this condition and drill into each detail page",
      },
      {
        name: "drilldown-link-text",
        type: "string",
        metavar: "TEXT",
        help: "With drilldown, prefer detail links matching this text (e.g. Edit or View)",
      },
      {
        name: "fields",
        type: "string",
        metavar: "A,B",
        help: "With drilldown, extract only detail fields matching these labels",
      },
      { name: "max-items", type: "int", default: DEFAULT_MAX_ITEMS, metavar: "N", help: "Max detail pages to visit" },
      moreOption(),
      { name: "session", type: "string", default: "new" },
      { name: "auth", type: "string", metavar: "NAME" },
    ],
    conflicts: [["auth", "id"]],
  }),
  run: commandQuery,
};
