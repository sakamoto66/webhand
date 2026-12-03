/** Drilldown results as text for Claude. */

import type { DrilldownItem, DrilldownResult } from "./types.ts";

/** Formats drilldown results compactly for Claude in json, table, or markdown. */
export function formatDrilldown(result: DrilldownResult, style: "json" | "table" | "markdown" = "json"): string {
  if (style === "json") return JSON.stringify(result, null, 2);
  const keys = [...new Set(result.items.flatMap((item) => Object.keys(item.fields)))];
  const header = [
    `DRILLDOWN: visited=${result.visited} matched=${result.matched} seen=${result.seen}${result.skipped_no_link ? ` skipped_no_detail_link=${result.skipped_no_link}` : ""}${result.truncated ? " (truncated)" : ""}`,
    ...result.items
      .filter((item) => item.link_uncertain)
      .map((item) => `UNCERTAIN LINK (first link of the row used): ${item.title || item.row.slice(0, 60)}`),
    ...result.items.flatMap((item) => {
      const name = item.title || item.row.slice(0, 60);
      return [
        ...(item.missing_fields ? [`MISSING (${name}): ${item.missing_fields.join(", ")}`] : []),
        ...(item.uncertain_fields ?? []).map((u) => `UNCERTAIN (${name}): ${u.field} may be ${u.label}=${u.value}`),
      ];
    }),
  ];
  if (!result.items.length) return `${header[0]}\n(no matching items)`;
  const lacking = result.items.some((item) => item.snippet && (item.missing_fields || item.uncertain_fields));
  const cols = keys.length ? ["title", ...keys, ...(lacking ? ["snippet"] : [])] : ["title", "snippet"];
  const cell = (item: DrilldownItem, col: string) => {
    if (col === "title") return item.title || item.row.slice(0, 60);
    if (col === "snippet") return (item.snippet ?? "").replace(/\s+/g, " ").slice(0, 120);
    return item.fields[col] ?? "";
  };
  if (style === "markdown") {
    const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
    return [
      ...header,
      `| ${cols.map(esc).join(" | ")} |`,
      `| ${cols.map(() => "---").join(" | ")} |`,
      ...result.items.map((item) => `| ${cols.map((c) => esc(cell(item, c))).join(" | ")} |`),
    ].join("\n");
  }
  const lines = [...header, cols.join("\t")];
  for (const item of result.items) lines.push(cols.map((c) => cell(item, c).replace(/\t/g, " ")).join("\t"));
  return lines.join("\n");
}
