/** Loads batch input parameter rows from CSV (RFC-4180) or JSON files for `wiz-browser playbook run`. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function parseCsvRows(raw: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"' && raw[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || (ch === "\r" && raw[i + 1] === "\n")) {
      if (ch === "\r") i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  rows.push(row);
  return rows;
}

/** Loads rows from a CSV or JSON file for `wiz-browser playbook run <id> --input FILE`. */
export function loadBatchInputRows(filePath: string): Record<string, string>[] {
  const abs = resolve(filePath);
  const raw = readFileSync(abs, "utf8").trim();
  if (!raw) return [];
  if (abs.endsWith(".json")) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("JSON input must be an array of parameter objects.");
    return parsed.map((row) => {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(row as Record<string, unknown>)) out[k] = String(v ?? "");
      return out;
    });
  }
  const rows = parseCsvRows(raw);
  if (rows.length < 2) return [];
  const headers = rows[0];
  return rows
    .slice(1)
    .filter((r) => r.some(Boolean))
    .map((r) => {
      const obj: Record<string, string> = {};
      for (let i = 0; i < headers.length; i++) obj[headers[i]] = r[i] ?? "";
      return obj;
    });
}
