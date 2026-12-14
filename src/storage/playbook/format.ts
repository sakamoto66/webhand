/** Playbook schema types, ID validation, parameter substitution, and TOML parsing/serialization. */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { parse as parseToml } from "smol-toml";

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

export type PlaybookSpec = Omit<Playbook, "scope" | "path" | "digest">;

const VALID_ID = /^[a-z0-9][a-z0-9/_-]{0,80}$/i;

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
    else if (v && typeof v === "object" && "description" in v) {
      out[k] = String((v as { description: unknown }).description);
    }
  }
  return out;
}

export function parsePlaybookFile(filePath: string, root: string, scope: PlaybookScope): Playbook | null {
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

function pushTomlArray(lines: string[], key: string, values: string[], leadingBlank = false): void {
  if (!values.length) return;
  if (leadingBlank) lines.push("");
  lines.push(`${key} = [`);
  for (const v of values) lines.push(`  ${tomlString(v)},`);
  lines.push("]");
}

/** Serializes a Playbook into clean, human-editable, Git-diffable TOML. */
export function serializePlaybook(spec: PlaybookSpec): string {
  const lines: string[] = [
    `id = ${tomlString(spec.id)}`,
    `title = ${tomlString(spec.title)}`,
    `status = ${tomlString(spec.status)}`,
  ];
  if (spec.domains.length) lines.push(`domains = [${spec.domains.map(tomlString).join(", ")}]`);
  if (spec.start_url) lines.push(`start_url = ${tomlString(spec.start_url)}`);
  if (spec.mode !== "normal") lines.push(`mode = ${tomlString(spec.mode)}`);
  if (spec.viewport) lines.push(`viewport = ${tomlString(spec.viewport)}`);
  pushTomlArray(lines, "facts", spec.facts);
  pushTomlArray(lines, "steps", spec.steps, true);
  pushTomlArray(lines, "checks", spec.checks, true);
  const paramKeys = Object.keys(spec.params);
  if (paramKeys.length) {
    lines.push("", "[params]");
    for (const k of paramKeys) lines.push(`${k} = ${tomlString(spec.params[k])}`);
  }
  return `${lines.join("\n")}\n`;
}
