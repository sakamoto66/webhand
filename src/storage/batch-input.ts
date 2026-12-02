/** Reads a batch input file (CSV or JSON) into rows of string values. */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { SessionError } from "../core/errors.ts";
import { quote } from "../core/format.ts";
import { isFile } from "../core/fs.ts";

interface ParsedRows {
  keys: string[];
  rows: Record<string, string>[];
}

/** Column/key names that look like credentials: credentials must be entered directly in Chrome by a person. */
const CREDENTIAL_KEY =
  /^(?:.*[_-])?(?:password|passwd|passcode|otp|totp|pin|cvv|cvc|card_number|credit_card|secret|api_key|access_token)$/i;

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

/** The records of a CSV text, each a list of cells. */
function csvRecords(clean: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new SessionError("CSV has an unclosed quoted field");
  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

/** RFC 4180 CSV parser supporting quoted fields, embedded commas/quotes/newlines, CRLF, and UTF-8 BOM. */
export function parseCsv(text: string): ParsedRows {
  const records = csvRecords(text.startsWith("\uFEFF") ? text.slice(1) : text);
  const nonEmpty = records.filter((cells) => cells.some((cell) => cell.trim() !== ""));
  if (nonEmpty.length < 2) {
    throw new SessionError("CSV must contain a header row and at least one data row");
  }
  const keys = nonEmpty[0].map((header) => header.trim());
  const seen = new Set<string>();
  for (const key of keys) {
    if (!key) throw new SessionError("CSV header contains an empty column name");
    if (seen.has(key)) throw new SessionError(`CSV header contains duplicate column ${quote(key)}`);
    seen.add(key);
  }

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < nonEmpty.length; r++) {
    const cells = nonEmpty[r];
    if (cells.length !== keys.length) {
      throw new SessionError(`CSV row ${r}: expected ${keys.length} columns, got ${cells.length}`);
    }
    const row: Record<string, string> = {};
    for (let c = 0; c < keys.length; c++) {
      row[keys[c]] = cells[c];
    }
    rows.push(row);
  }
  return { keys, rows };
}

/** Parses a JSON array of flat key-value objects into batch rows. */
export function parseJsonRows(text: string): ParsedRows {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new SessionError(`Invalid JSON input: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new SessionError("JSON input must be a non-empty array of objects");
  }
  const keySet = new Set<string>();
  const rows: Record<string, string>[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new SessionError(`JSON row ${i + 1}: expected an object`);
    }
    const row: Record<string, string> = {};
    for (const [rawKey, rawVal] of Object.entries(entry as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (!key) throw new SessionError(`JSON row ${i + 1}: empty key name`);
      if (rawVal === null || rawVal === undefined) {
        throw new SessionError(`JSON row ${i + 1}: key ${quote(key)} is null or missing`);
      }
      if (typeof rawVal === "object") {
        throw new SessionError(`JSON row ${i + 1}: key ${quote(key)} must be a string, number, or boolean`);
      }
      keySet.add(key);
      row[key] = String(rawVal);
    }
    rows.push(row);
  }
  return { keys: [...keySet], rows };
}

export function readInputFile(inputPath: string): {
  absPath: string;
  digest: string;
  keys: string[];
  rows: Record<string, string>[];
} {
  const absPath = resolve(inputPath);
  if (!isFile(absPath)) throw new SessionError(`Batch input file not found: ${inputPath}`);
  const ext = extname(absPath).toLowerCase();
  if (ext !== ".csv" && ext !== ".json") {
    throw new SessionError(`Unsupported batch input ${quote(ext || absPath)}: use .csv or .json`);
  }
  const bytes = readFileSync(absPath);
  const text = bytes.toString("utf8");
  const { keys, rows } = ext === ".csv" ? parseCsv(text) : parseJsonRows(text);
  return { absPath, digest: sha256(bytes), keys, rows };
}

export function checkNoCredentialKeys(keys: string[]): void {
  const forbidden = keys.filter((key) => CREDENTIAL_KEY.test(key));
  if (forbidden.length > 0) {
    throw new SessionError(
      `Batch input must not include credential columns (${forbidden.join(", ")}). Enter credentials directly in Chrome with a [person] step.`,
    );
  }
}
