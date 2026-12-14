/**
 * Unified lightweight Playbook storage (Layer 2 of webhand v2 experience).
 *
 * Replaces the separate `service.toml` + `runbooks/*.toml` + `checks/*.toml` + `batch` schemas with one
 * compact TOML format inspired by Claude in Chrome shortcuts:
 *   - Project-shared (Git): `.webhand/playbooks/<id>.toml`
 *   - Personal (user):      `~/.webhand/playbooks/<id>.toml`
 * Project files win over user files with the same id.
 * Safety rule preserved: `status = "draft"` playbooks never run automatically until explicitly approved.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { writeFileAtomic } from "../core/fs.ts";
import type { HistoryEntry } from "../core/types.ts";
import { home } from "../core/workspace.ts";

type PlaybookStatus = "draft" | "approved";
export type PlaybookMode = "normal" | "read_only";
export type PlaybookScope = "project" | "user";

export interface Playbook {
  id: string;
  title: string;
  status: PlaybookStatus;
  domains: string[];
  start_url: string;
  mode: PlaybookMode;
  facts: string[];
  params: Record<string, string>;
  steps: string[];
  checks: string[];
  viewport?: string;
  /** Runtime metadata (never written to TOML). */
  scope: PlaybookScope;
  path: string;
  digest: string;
}

export interface PlaybookCheckRecord {
  id: string;
  digest: string;
  timestamp: string;
  results: Record<string, "PASS" | "FAIL" | "INCONCLUSIVE">;
}

const VALID_ID = /^[a-z0-9][a-z0-9/_-]{0,80}$/i;

function projectPlaybooksDir(cwd = process.cwd()): string {
  return join(cwd, ".webhand", "playbooks");
}

export function userPlaybooksDir(): string {
  return join(home(), "playbooks");
}

function stateDir(): string {
  return join(home(), "playbooks-state");
}

function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

export function validatePlaybookId(id: string): string {
  const clean = id.trim().replace(/^\/+|\/+$/g, "");
  if (!VALID_ID.test(clean) || clean.includes("..")) {
    throw new Error(`Invalid playbook id "${id}". Use letters, numbers, "/", "-", or "_".`);
  }
  return clean;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v).trim()).filter(Boolean);
}

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
    else if (v && typeof v === "object" && "description" in v)
      out[k] = String((v as { description: unknown }).description);
  }
  return out;
}

function collectTomlFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const results: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".toml")) results.push(full);
    }
  };
  walk(root);
  return results.sort();
}

function parsePlaybookFile(filePath: string, root: string, scope: PlaybookScope): Playbook | null {
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = parseToml(raw) as Record<string, unknown>;
    const inferredId = relative(root, filePath)
      .replace(/\\/g, "/")
      .replace(/\.toml$/, "");
    const id = typeof parsed.id === "string" && parsed.id.trim() ? parsed.id.trim() : inferredId;
    const status: PlaybookStatus = parsed.status === "approved" ? "approved" : "draft";
    const mode: PlaybookMode = parsed.mode === "read_only" ? "read_only" : "normal";
    const start_url = typeof parsed.start_url === "string" ? parsed.start_url.trim() : "";
    const domains = stringArray(parsed.domains);
    if (!domains.length && start_url) {
      try {
        const host = new URL(start_url).host;
        if (host) domains.push(host);
      } catch {
        // Relative or parameterized start_url
      }
    }
    return {
      id,
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : id,
      status,
      domains,
      start_url,
      mode,
      facts: stringArray(parsed.facts),
      params: stringMap(parsed.params),
      steps: stringArray(parsed.steps),
      checks: stringArray(parsed.checks),
      ...(typeof parsed.viewport === "string" && parsed.viewport.trim() ? { viewport: parsed.viewport.trim() } : {}),
      scope,
      path: filePath,
      digest: digestOf(raw),
    };
  } catch {
    return null;
  }
}

/** Loads all playbooks (project overrides user on duplicate id). */
export function listPlaybooks(cwd = process.cwd()): Playbook[] {
  const byId = new Map<string, Playbook>();
  for (const [dir, scope] of [[userPlaybooksDir(), "user"] as const, [projectPlaybooksDir(cwd), "project"] as const]) {
    for (const file of collectTomlFiles(dir)) {
      const pb = parsePlaybookFile(file, dir, scope);
      if (pb) byId.set(pb.id, pb);
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function loadPlaybook(id: string, cwd = process.cwd()): Playbook | null {
  const clean = validatePlaybookId(id);
  return listPlaybooks(cwd).find((pb) => pb.id === clean) ?? null;
}

/** Finds approved playbooks matching a URL's host (and optionally scores by goal tokens). */
export function matchPlaybooks(
  url: string | null | undefined,
  goal?: string,
  cwd = process.cwd(),
): {
  matched: Playbook | null;
  domainFacts: string[];
  allowedDomains: string[];
} {
  let host = "";
  if (url) {
    try {
      host = new URL(url).host.toLowerCase();
    } catch {
      host = "";
    }
  }
  const approved = listPlaybooks(cwd).filter((pb) => pb.status === "approved");
  const forHost = host ? approved.filter((pb) => pb.domains.some((d) => d.toLowerCase() === host)) : [];
  const domainFacts = [...new Set(forHost.flatMap((pb) => pb.facts))];
  const allowedDomains = [...new Set(forHost.flatMap((pb) => pb.domains))];
  if (!forHost.length) return { matched: null, domainFacts, allowedDomains };
  if (!goal) return { matched: forHost.length === 1 ? forHost[0] : null, domainFacts, allowedDomains };

  const tokens = goal
    .toLowerCase()
    .split(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/i)
    .filter((t) => t.length >= 2);
  let best: { pb: Playbook; score: number } | null = null;
  for (const pb of forHost) {
    const hay = `${pb.id} ${pb.title} ${pb.steps.join(" ")}`.toLowerCase();
    const hits = tokens.filter((t) => hay.includes(t)).length;
    const score = tokens.length ? hits / tokens.length : 0;
    if (score >= 0.35 && (!best || score > best.score)) best = { pb, score };
  }
  return { matched: best?.pb ?? null, domainFacts, allowedDomains };
}

/** Substitutes `{param}` placeholders in text. Throws if required params are missing. */
export function fillParams(text: string, params: Record<string, string>): string {
  return text.replace(/\{([a-zA-Z0-9_-]+)\}/g, (_match, key) => {
    if (!(key in params)) throw new Error(`Missing required playbook parameter: ${key}`);
    return params[key];
  });
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

/** Serializes a Playbook into clean, human-editable, Git-diffable TOML. */
function serializePlaybook(spec: Omit<Playbook, "scope" | "path" | "digest">): string {
  const lines: string[] = [
    `id = ${tomlString(spec.id)}`,
    `title = ${tomlString(spec.title)}`,
    `status = ${tomlString(spec.status)}`,
  ];
  if (spec.domains.length) {
    lines.push(`domains = [${spec.domains.map(tomlString).join(", ")}]`);
  }
  if (spec.start_url) lines.push(`start_url = ${tomlString(spec.start_url)}`);
  if (spec.mode !== "normal") lines.push(`mode = ${tomlString(spec.mode)}`);
  if (spec.viewport) lines.push(`viewport = ${tomlString(spec.viewport)}`);
  if (spec.facts.length) {
    lines.push("facts = [");
    for (const f of spec.facts) lines.push(`  ${tomlString(f)},`);
    lines.push("]");
  }
  if (spec.steps.length) {
    lines.push("", "steps = [");
    for (const s of spec.steps) lines.push(`  ${tomlString(s)},`);
    lines.push("]");
  }
  if (spec.checks.length) {
    lines.push("", "checks = [");
    for (const c of spec.checks) lines.push(`  ${tomlString(c)},`);
    lines.push("]");
  }
  const paramKeys = Object.keys(spec.params);
  if (paramKeys.length) {
    lines.push("", "[params]");
    for (const k of paramKeys) lines.push(`${k} = ${tomlString(spec.params[k])}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Saves a playbook (always starting as `draft` unless explicitly approving an existing draft). */
export function savePlaybook(
  spec: Omit<Playbook, "scope" | "path" | "digest">,
  scope: PlaybookScope = "project",
  cwd = process.cwd(),
): Playbook {
  const id = validatePlaybookId(spec.id);
  const root = scope === "project" ? projectPlaybooksDir(cwd) : userPlaybooksDir();
  const filePath = join(root, `${id}.toml`);
  mkdirSync(dirname(filePath), { recursive: true });
  const content = serializePlaybook({ ...spec, id });
  writeFileAtomic(filePath, content);
  return parsePlaybookFile(filePath, root, scope) as Playbook;
}

/** Transitions an existing playbook's status from `draft` to `approved` (only after user confirmation). */
export function approvePlaybook(id: string, cwd = process.cwd()): Playbook {
  const pb = loadPlaybook(id, cwd);
  if (!pb) throw new Error(`Playbook not found: ${id}`);
  return savePlaybook(
    {
      id: pb.id,
      title: pb.title,
      status: "approved",
      domains: pb.domains,
      start_url: pb.start_url,
      mode: pb.mode,
      facts: pb.facts,
      params: pb.params,
      steps: pb.steps,
      checks: pb.checks,
      ...(pb.viewport ? { viewport: pb.viewport } : {}),
    },
    pb.scope,
    cwd,
  );
}

/** Distills a session's executed history into a safe, secret-redacted draft playbook. */
export function distillFromHistory(options: {
  id: string;
  title?: string;
  startUrl: string;
  history: HistoryEntry[];
  valueLabels?: string[];
  facts?: string[];
  checks?: string[];
  mode?: PlaybookMode;
}): Omit<Playbook, "scope" | "path" | "digest"> {
  const id = validatePlaybookId(options.id);
  let cleanUrl = options.startUrl;
  const domains: string[] = [];
  try {
    const u = new URL(options.startUrl);
    if (u.host) domains.push(u.host);
    // Strip query values to avoid leaking personal/session data into Git playbooks
    u.search = "";
    cleanUrl = u.toString();
  } catch {
    // Keep as-is for non-HTTP paths
  }
  const params: Record<string, string> = {};
  const steps: string[] = [];
  let paramCounter = 1;
  for (const entry of options.history) {
    if (!entry.kind || entry.kind === "missing" || entry.kind === "stale" || entry.kind === "wait") continue;
    const label = String(entry.action ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
    if (entry.kind === "fill" || entry.kind === "fill_box") {
      const paramKey =
        label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_|_$/g, "")
          .slice(0, 24) || `value_${paramCounter++}`;
      params[paramKey] = `Value for ${label || paramKey}`;
      steps.push(`Fill "${label || paramKey}" with {${paramKey}}`);
    } else if (entry.kind === "click" || entry.kind === "click_box") {
      steps.push(`Click "${label}"`);
    } else if (entry.kind === "select") {
      steps.push(`Select "${label}"`);
    } else if (entry.kind === "tab") {
      steps.push("Switch to the newly opened tab");
    }
  }
  for (const label of options.valueLabels ?? []) {
    const key = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 24);
    if (key && !(key in params)) params[key] = `Value for ${label}`;
  }
  return {
    id,
    title: options.title?.trim() || id,
    status: "draft",
    domains,
    start_url: cleanUrl,
    mode: options.mode ?? "normal",
    facts: options.facts ?? [],
    params,
    steps,
    checks: options.checks ?? [],
  };
}

/** Loads the last recorded check verdict for regression comparison. */
export function loadCheckRecord(id: string): PlaybookCheckRecord | null {
  const safeName = validatePlaybookId(id).replace(/\//g, "__");
  const file = join(stateDir(), `${safeName}.json`);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as PlaybookCheckRecord;
  } catch {
    return null;
  }
}

export function saveCheckRecord(record: PlaybookCheckRecord): void {
  const safeName = validatePlaybookId(record.id).replace(/\//g, "__");
  mkdirSync(stateDir(), { recursive: true });
  writeFileAtomic(join(stateDir(), `${safeName}.json`), JSON.stringify(record, null, 2), { mode: 0o600 });
}

/** Loads rows from a CSV or JSON file for `webhand playbook run <id> --input FILE`. */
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
  // Minimal RFC-4180 CSV parser (handles quoted commas and escaped quotes)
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
    } else if (ch === '"') {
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
