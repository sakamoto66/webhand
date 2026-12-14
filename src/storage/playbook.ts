/**
 * Unified lightweight Playbook storage (Layer 2 of webhand experience).
 *
 * Stores reusable workflows (`facts`, `params`, `steps`, `checks`) in a single compact TOML format:
 *   - Project-shared (Git): `.webhand/playbooks/<id>.toml`
 *   - Personal (user):      `~/.webhand/playbooks/<id>.toml`
 * Project files win over user files with the same id.
 * Safety rule preserved: `status = "draft"` playbooks never run automatically until explicitly approved.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../core/fs.ts";
import { home } from "../core/workspace.ts";
import { loadBatchInputRows } from "./playbook/batch.ts";
import { distillFromHistory } from "./playbook/distill.ts";
import {
  fillParams,
  type Playbook,
  type PlaybookCheckRecord,
  type PlaybookMode,
  type PlaybookScope,
  type PlaybookSpec,
  parsePlaybookFile,
  serializePlaybook,
  validatePlaybookId,
} from "./playbook/format.ts";

export {
  distillFromHistory,
  fillParams,
  loadBatchInputRows,
  type Playbook,
  type PlaybookCheckRecord,
  type PlaybookMode,
  type PlaybookScope,
  validatePlaybookId,
};

function projectPlaybooksDir(cwd = process.cwd()): string {
  return join(cwd, ".webhand", "playbooks");
}

export function userPlaybooksDir(): string {
  return join(home(), "playbooks");
}

function stateDir(): string {
  return join(home(), "playbooks-state");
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

/** Saves a playbook (always starting as `draft` unless explicitly approving an existing draft). */
export function savePlaybook(spec: PlaybookSpec, scope: PlaybookScope = "project", cwd = process.cwd()): Playbook {
  const id = validatePlaybookId(spec.id);
  const root = scope === "project" ? projectPlaybooksDir(cwd) : userPlaybooksDir();
  const filePath = join(root, `${id}.toml`);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileAtomic(filePath, serializePlaybook({ ...spec, id }));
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
