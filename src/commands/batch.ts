/** The `batch` command: initialize, inspect, skip rows, list, or clear a multi-row runbook batch. */

import type { Args } from "../args.ts";
import * as batch from "../storage/batch.ts";
import { CliExit, FAILED, OK, print } from "./context.ts";
import type { CommandDef } from "./types.ts";

function formatCounts(state: batch.BatchState): string {
  const counts = batch.batchCounts(state);
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([status, count]) => `${status}=${count}`);
  return parts.join(" ");
}

function printStatus(state: batch.BatchState): void {
  print(`BATCH ${state.id} runbook=${state.runbook} [${state.runbook_status}] rows=${state.rows.length}`);
  print(`INPUT: ${state.input_path} (params: ${state.param_keys.join(", ")})`);
  print(`SUMMARY: ${formatCounts(state)}`);
  print("");
  print("| Row | Status | Attempts | Reason | Log |");
  print("| --- | --- | --- | --- | --- |");
  for (const row of state.rows) {
    const attempts = row.attempts != null ? String(row.attempts) : "-";
    const reason = (row.reason ?? "-").replaceAll("|", "\\|").replaceAll("\n", " ");
    const log = row.log ?? "-";
    print(`| ${row.row} | ${row.status} | ${attempts} | ${reason} | ${log} |`);
  }
  const next = state.rows.find((r) => r.status === "pending");
  if (next) {
    print("");
    print(`NEXT: webhand start --batch ${state.id} --session new`);
  }
}

function initAction(args: Args): number {
  if (!args.runbook) throw new CliExit("batch init needs --runbook SERVICE/NAME");
  if (!args.input) throw new CliExit("batch init needs --input PATH (.csv or .json)");
  const { state, startUrl } = batch.initBatch({
    runbookName: args.runbook,
    inputPath: args.input,
    allowDraft: args.allow_draft,
    id: args.name,
  });
  if (args.json) {
    print(JSON.stringify(state, null, 2));
    return OK;
  }
  print(`BATCH CREATED ${state.id}`);
  print(`  runbook: ${state.runbook} [${state.runbook_status}]`);
  print(`  start_url: ${startUrl}`);
  print(`  input: ${state.input_path} (${state.rows.length} rows; params: ${state.param_keys.join(", ")})`);
  print(`NEXT: get user agreement, then run each row with: webhand start --batch ${state.id} --session new`);
  return OK;
}

function listAction(args: Args): number {
  const items = batch.listBatches();
  if (args.json) {
    print(JSON.stringify(items, null, 2));
    return OK;
  }
  if (!items.length) {
    print("BATCHES: (none)");
    return OK;
  }
  print("BATCHES:");
  for (const item of items) {
    print(`  ${item.id}  runbook=${item.runbook}  rows=${item.rows.length}  ${formatCounts(item)}`);
  }
  return OK;
}

/** The batch `status` shows without a name: the first one listed. */
function firstBatchId(): string {
  const items = batch.listBatches();
  if (!items.length) throw new CliExit("No batches found. Create one with: webhand batch init");
  return items[0].id;
}

function statusAction(args: Args): number {
  const state = batch.loadBatch(args.name || firstBatchId());
  if (args.json) {
    print(JSON.stringify({ ...state, counts: batch.batchCounts(state) }, null, 2));
    return OK;
  }
  printStatus(state);
  return OK;
}

function skipAction(args: Args): number {
  if (!args.name) throw new CliExit("batch skip needs NAME:ROW (1-based row number)");
  const { id, row } = batch.parseBatchSpec(args.name);
  if (row == null) throw new CliExit("batch skip needs NAME:ROW (1-based row number)");
  const entry = batch.skipRow(id, row, args.reason);
  print(`SKIPPED batch=${id} row=${entry.row} reason=${entry.reason}`);
  return OK;
}

function clearAction(args: Args): number {
  if (!args.name) throw new CliExit("batch clear needs a batch NAME");
  if (!batch.removeBatch(args.name)) {
    print(`No batch ${args.name}`);
    return FAILED;
  }
  print(`CLEARED batch ${args.name}`);
  return OK;
}

/** The order is the one help and the choice error list. */
const ACTIONS = {
  init: initAction,
  status: statusAction,
  list: listAction,
  skip: skipAction,
  clear: clearAction,
};

async function commandBatch(args: Args): Promise<number> {
  // The parser has already checked the action against its choices.
  return ACTIONS[args.action as keyof typeof ACTIONS](args);
}

export const batchCommand: CommandDef = {
  name: "batch",
  session: "none",
  spec: () => ({
    help: "Run a reviewed runbook across rows of a CSV or JSON file: init, status, list, skip, clear",
    positionals: [
      { name: "action", choices: Object.keys(ACTIONS) },
      { name: "name", optional: true },
    ],
    options: [
      { name: "runbook", type: "string", metavar: "SERVICE/NAME", help: "With init: runbook to execute for each row" },
      { name: "input", type: "string", metavar: "PATH", help: "With init: CSV or JSON file containing row params" },
      { name: "allow-draft", type: "boolean", help: "With init: allow a draft runbook" },
      { name: "reason", type: "string", help: "With skip: reason for skipping the row" },
      { name: "json", type: "boolean", default: false, help: "Print output as JSON" },
    ],
  }),
  run: commandBatch,
};
