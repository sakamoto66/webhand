/** `wiz-browser read`: compact page summary, element search, deterministic extraction, drilldown, and visual Q&A. */

import type { Format, Kind, Rows } from "../extract/index.ts";
import { compactJson } from "../mcp/format.ts";
import { executeRead } from "../service/read.ts";
import type { ReadMode } from "../service/types.ts";
import { OK, print } from "./context.ts";
import type { CommandDef } from "./types.ts";

export const readCommand: CommandDef = {
  name: "read",
  session: "required",
  spec: () => ({
    help: "Read the current page (summary, elements/find, extract, drilldown, visual Q&A)",
    positionals: [{ name: "mode", optional: true, choices: ["summary", "elements", "extract", "drilldown", "visual"] }],
    options: [
      { name: "id", type: "string", default: "default", help: "Session id" },
      { name: "query", type: "string", help: "Filter elements by keyword/role (mode=elements)" },
      { name: "all", type: "boolean", default: false, help: "Include offscreen elements" },
      { name: "read", type: "string", multiple: true, help: "One-shot read layer kinds" },
      { name: "kind", type: "string", choices: ["table", "list", "link", "fields", "text"], help: "Extract kind" },
      { name: "within", type: "string", help: "Region filter for extract" },
      { name: "columns", type: "string", help: "Comma-separated columns for table extract" },
      { name: "table", type: "int", help: "1-based table index" },
      { name: "rows", type: "string", choices: ["raw", "data"], help: "Table row filter" },
      { name: "expect-count", type: "int", help: "Expected record count" },
      { name: "format", type: "string", choices: ["json", "table", "csv", "markdown"], help: "Extract output format" },
      { name: "out", type: "string", help: "Write extract output to file" },
      { name: "match", type: "string", help: "Row match criterion (drilldown)" },
      { name: "link-text", type: "string", help: "Detail link label (drilldown)" },
      { name: "fields", type: "string", help: "Comma-separated field names (drilldown)" },
      { name: "max-items", type: "int", help: "Max detail pages to visit (drilldown)" },
      { name: "more", type: "string", help: "Pagination control (drilldown)" },
      { name: "question", type: "string", help: "Visual question for Jev Vision (mode=visual)" },
      { name: "choice", type: "string", multiple: true, help: "Discrete choices for visual question" },
    ],
  }),
  async run(args) {
    const mode =
      (args.mode as ReadMode | undefined) ??
      (args.question ? "visual" : args.kind ? "extract" : args.query || args.all ? "elements" : "summary");
    const result = await executeRead({
      session: args.id,
      mode,
      query: args.query,
      all: Boolean(args.all),
      read_kinds: args.read?.length ? args.read : undefined,
      kind: args.kind as Kind | undefined,
      within: args.within,
      columns: args.columns
        ? String(args.columns)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
      table: args.table,
      rows: args.rows as Rows | undefined,
      expect_count: args.expect_count,
      format: args.format as Format | undefined,
      out: args.out,
      match: args.match,
      link_text: args.link_text,
      fields: args.fields
        ? String(args.fields)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
      max_items: args.max_items,
      more: args.more,
      question: args.question,
      choices: args.choice?.length ? args.choice : undefined,
    });
    print(compactJson(result));
    return result.exit_code ?? OK;
  },
};
