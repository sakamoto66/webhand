/** Distills an executed session history into a secret-redacted draft Playbook. */

import type { HistoryEntry } from "../../core/types.ts";
import { type PlaybookMode, type PlaybookSpec, validatePlaybookId } from "./format.ts";

function slugParamKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 24);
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
}): PlaybookSpec {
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
      const paramKey = slugParamKey(label) || `value_${paramCounter++}`;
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
    const key = slugParamKey(label);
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
