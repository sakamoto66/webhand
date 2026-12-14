/**
 * What webhand remembers about a site from its own runs (v2, stage 3), kept in the user's folder:
 * $WEBHAND_HOME/memory/<host>.json. For each kind of page (the address with ids and query values taken out),
 * the operations tried on it (kind and label) and what each did: how often the page changed, and where it went.
 * Only labels of controls that read as plain names are kept, and none from inside a list item (a result, a row,
 * a card: its label is the page's content, such as a name or a title); typed text, values, query values, and anything
 * that looks like personal data never are. Operations from runs that ended done are offered to Jev on the same kind
 * of page (hints()).
 */

import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../core/fs.ts";
import type { NormalizedBox } from "../core/types.ts";
import { home } from "../core/workspace.ts";

const MAX_PAGES = 200;
const MAX_TRANSITIONS = 30;
const MAX_LESSONS = 15;
const MAX_LANDMARKS = 15;
const MAX_LABEL = 60;
const MAX_LESSON = 140;
const RECORDED_KINDS = new Set(["click", "select", "hover"]);

interface Transition {
  kind: string;
  label: string;
  tried: number;
  changed: number;
  /** How many runs that finished as done had this operation among their steps. */
  ok?: number;
  /** Where the page went when it changed: shape of the new address, with how many times. */
  to: Record<string, number>;
}

export interface VisualLandmark {
  intent: string;
  box: NormalizedBox;
  hits: number;
}

interface PageMemory {
  seen: number;
  transitions: Record<string, Transition>;
  /** Non-PII operational lessons learned from replans/failures on this page shape (e.g. date formats, quirks). */
  lessons?: string[];
  /** Visual bounding box hints recorded when Jev Vision fallback succeeded on this page shape. */
  landmarks?: VisualLandmark[];
}

export interface HostMemory {
  host: string;
  pages: Record<string, PageMemory>;
}

/** Whether site memory is recorded and offered. Honors legacy WEBHAND_KNOWLEDGE=0 as well. */
export function memoryEnabled(): boolean {
  return process.env.WEBHAND_MEMORY !== "0" && process.env.WEBHAND_KNOWLEDGE !== "0";
}

/** Whether recorded site memory is offered to Jev. Honors legacy WEBHAND_KNOWLEDGE_USE=0 as well. */
export function memoryUseEnabled(): boolean {
  return process.env.WEBHAND_MEMORY_USE !== "0" && process.env.WEBHAND_KNOWLEDGE_USE !== "0";
}

/** Default folder: $WEBHAND_HOME/memory, migrating legacy $WEBHAND_HOME/knowledge on first use. */
function defaultMemoryDir(): string {
  const current = join(home(), "memory");
  const legacy = join(home(), "knowledge");
  if (!existsSync(current) && existsSync(legacy)) {
    try {
      renameSync(legacy, current);
    } catch {
      return legacy;
    }
  }
  return current;
}

/** The kind of page an address is: numbers and ids in the path become :n and :id, query values are dropped. */
export function pageShape(url: unknown): { host: string; shape: string } | null {
  if (typeof url !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!/^(https?|file):$/.test(parsed.protocol)) return null;
  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      if (/^\d+$/.test(segment)) return ":n";
      if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(segment) || /^[0-9a-f]{12,}$/i.test(segment)) return ":id";
      if (segment.length > 40 || (/\d/.test(segment) && /[a-z]/i.test(segment) && segment.length > 16)) return ":x";
      return segment.toLowerCase();
    });
  const keys = [...new Set([...parsed.searchParams.keys()])].sort();
  const host = parsed.protocol === "file:" ? "local" : parsed.host.toLowerCase();
  return { host, shape: `/${segments.join("/")}${keys.length ? `?${keys.join("&")}` : ""}` };
}

/** A control label that is safe to keep: short, plain, with no address, no long number, nothing like a name field. */
export function plainLabel(label: unknown): string | null {
  if (typeof label !== "string") return null;
  const text = label.replace(/\s+/g, " ").trim();
  if (!text || text.length > MAX_LABEL) return null;
  if (/@|https?:|\d{5,}/.test(text)) return null;
  return text;
}

/** A short non-PII lesson safe to store in site memory. */
function safeLesson(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > MAX_LESSON) return null;
  if (/@|https?:|\d{5,}/.test(clean)) return null;
  return clean;
}

const MAX_HINTS = 5;
// Entries in a run's history that are not an operation. After a step, an answer or a NOT_VISIBLE choice means the run was stuck there.
const DEAD_END = new Set(["answer", "missing"]);

export class SiteMemory {
  private readonly dir: string;
  private readonly use: boolean;

  /** use: whether hints() offers what is remembered; recording goes on either way. */
  constructor(dir?: string, use = true) {
    this.dir = dir ?? defaultMemoryDir();
    this.use = use;
  }

  private file(host: string): string {
    return join(this.dir, `${host.replace(/[^a-z0-9.-]/g, "_")}.json`);
  }

  private save(host: string, memory: HostMemory): void {
    writeFileAtomic(this.file(host), JSON.stringify(memory, null, 1), { mode: 0o600 });
  }

  load(host: string): HostMemory {
    try {
      return JSON.parse(readFileSync(this.file(host), "utf8")) as HostMemory;
    } catch {
      return { host, pages: {} };
    }
  }

  /** One executed operation: what was tried on the page at `from`, and whether the page at `to` differs. */
  record(step: {
    from: unknown;
    to: unknown;
    kind: string;
    label: unknown;
    changed: boolean;
    /** The control sits in a list item (a row, a card, a result): its label is content, not a control. */
    inItem?: boolean;
  }): boolean {
    if (!RECORDED_KINDS.has(step.kind) || step.inItem) return false;
    const label = plainLabel(step.label);
    const from = pageShape(step.from);
    if (!label || !from) return false;
    const to = pageShape(step.to);
    const memory = this.load(from.host);
    const keys = Object.keys(memory.pages);
    if (!memory.pages[from.shape] && keys.length >= MAX_PAGES) return false;
    memory.pages[from.shape] ??= { seen: 0, transitions: {} };
    const page = memory.pages[from.shape];
    page.seen += 1;
    const key = `${step.kind}|${label}`;
    if (!page.transitions[key] && Object.keys(page.transitions).length >= MAX_TRANSITIONS) return false;
    page.transitions[key] ??= { kind: step.kind, label, tried: 0, changed: 0, to: {} };
    const transition = page.transitions[key];
    transition.tried += 1;
    if (step.changed) {
      transition.changed += 1;
      if (to && to.host === from.host && to.shape !== from.shape)
        transition.to[to.shape] = (transition.to[to.shape] ?? 0) + 1;
    }
    this.save(from.host, memory);
    return true;
  }

  /** Records a short non-PII lesson learned for a page shape (e.g. format quirk or obstacle). */
  recordLesson(url: unknown, lesson: unknown): boolean {
    const clean = safeLesson(lesson);
    const from = pageShape(url);
    if (!clean || !from) return false;
    const memory = this.load(from.host);
    if (!memory.pages[from.shape] && Object.keys(memory.pages).length >= MAX_PAGES) return false;
    memory.pages[from.shape] ??= { seen: 0, transitions: {} };
    const page = memory.pages[from.shape];
    page.lessons ??= [];
    if (page.lessons.includes(clean)) return false;
    if (page.lessons.length >= MAX_LESSONS) page.lessons.shift();
    page.lessons.push(clean);
    this.save(from.host, memory);
    return true;
  }

  /** Records a visual bounding box hit on a page shape so future Jev Vision fallbacks have prior hints. */
  recordLandmark(url: unknown, intent: unknown, box: NormalizedBox): boolean {
    const clean = plainLabel(intent);
    const from = pageShape(url);
    if (!clean || !from) return false;
    const memory = this.load(from.host);
    if (!memory.pages[from.shape] && Object.keys(memory.pages).length >= MAX_PAGES) return false;
    memory.pages[from.shape] ??= { seen: 0, transitions: {} };
    const page = memory.pages[from.shape];
    page.landmarks ??= [];
    const existing = page.landmarks.find((l) => l.intent.toLowerCase() === clean.toLowerCase());
    if (existing) {
      existing.box = box;
      existing.hits += 1;
    } else {
      if (page.landmarks.length >= MAX_LANDMARKS) page.landmarks.shift();
      page.landmarks.push({ intent: clean, box, hits: 1 });
    }
    this.save(from.host, memory);
    return true;
  }

  /** Stored lessons for this page shape (fed only to Jev, never to host LLM by default). */
  lessons(url: unknown): string[] {
    const from = pageShape(url);
    if (!this.use || !from) return [];
    return [...(this.load(from.host).pages[from.shape]?.lessons ?? [])];
  }

  /** Stored visual landmarks for this page shape. */
  landmarks(url: unknown): VisualLandmark[] {
    const from = pageShape(url);
    if (!this.use || !from) return [];
    return [...(this.load(from.host).pages[from.shape]?.landmarks ?? [])];
  }

  /**
   * A run finished as done: its click and select steps are marked as the way that worked, except the ones that led
   * nowhere. A step does not count when the run was stuck on the page it led to (the next entry is an answer to
   * Jev's question, or a NOT_VISIBLE choice) or when it changed nothing. `history` is the whole history, so that
   * those entries are there to be seen.
   */
  confirm(history: { kind?: unknown; action?: unknown; url?: unknown; page_changed?: unknown }[]): void {
    const seen = new Set<string>();
    history.forEach((step, i) => {
      const label = plainLabel(step.action);
      const from = pageShape(step.url);
      if (!label || !from || !RECORDED_KINDS.has(String(step.kind)) || step.page_changed === false) return;
      if (DEAD_END.has(String(history[i + 1]?.kind))) return;
      const memory = this.load(from.host);
      const transition = memory.pages[from.shape]?.transitions[`${step.kind}|${label}`];
      const mark = `${from.host}|${from.shape}|${step.kind}|${label}`;
      if (!transition || seen.has(mark)) return;
      seen.add(mark);
      transition.ok = (transition.ok ?? 0) + 1;
      this.save(from.host, memory);
    });
  }

  /** The sites that have remembered experience, with how much. */
  hosts(): { host: string; pages: number; operations: number; worked: number }[] {
    let files: string[] = [];
    try {
      files = readdirSync(this.dir).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    return files.sort().map((name) => {
      const memory = JSON.parse(readFileSync(join(this.dir, name), "utf8")) as HostMemory;
      const transitions = Object.values(memory.pages).flatMap((page) => Object.values(page.transitions));
      return {
        host: memory.host,
        pages: Object.keys(memory.pages).length,
        operations: transitions.length,
        worked: transitions.filter((t) => (t.ok ?? 0) > 0).length,
      };
    });
  }

  /** What is remembered about a site, as lines a person can read. */
  describe(host: string): string[] {
    const memory = this.load(host);
    return Object.entries(memory.pages).flatMap(([shape, page]) => [
      `${shape} (seen ${page.seen})`,
      ...Object.values(page.transitions).map((t) => {
        const goes = Object.entries(t.to).sort((a, b) => b[1] - a[1])[0]?.[0];
        return `  ${t.kind.toUpperCase()} "${t.label}": tried ${t.tried}, page changed ${t.changed}, worked ${t.ok ?? 0}${goes ? `, goes to ${goes}` : ""}`;
      }),
      ...(page.lessons ?? []).map((l) => `  LESSON: ${l}`),
      ...(page.landmarks ?? []).map(
        (lm) =>
          `  VISUAL "${lm.intent}": hits ${lm.hits} box=[${lm.box.left.toFixed(2)},${lm.box.top.toFixed(2)},${lm.box.right.toFixed(2)},${lm.box.bottom.toFixed(2)}]`,
      ),
    ]);
  }

  /** Forgets a site, or every site when host is null. Returns how many files went. */
  forget(host: string | null): number {
    const names = host === null ? this.hosts().map((h) => h.host) : [host];
    let removed = 0;
    for (const name of names) {
      try {
        rmSync(this.file(name));
        removed += 1;
      } catch {
        // Nothing was remembered about it.
      }
    }
    return removed;
  }

  /** What worked before on this kind of page: operations of runs that finished as done, the most often first. */
  hints(url: unknown): { operation: string; label: string; worked: string; goes_to?: string }[] {
    const from = pageShape(url);
    if (!this.use || !from) return [];
    const page = this.load(from.host).pages[from.shape];
    if (!page) return [];
    return Object.values(page.transitions)
      .filter((t) => (t.ok ?? 0) > 0)
      .sort((a, b) => (b.ok ?? 0) - (a.ok ?? 0) || b.changed / b.tried - a.changed / a.tried)
      .slice(0, MAX_HINTS)
      .map((t) => {
        const goes = Object.entries(t.to).sort((a, b) => b[1] - a[1])[0]?.[0];
        return {
          operation: t.kind.toUpperCase(),
          label: t.label,
          worked: `${t.ok} of ${t.tried} tries`,
          ...(goes ? { goes_to: goes } : {}),
        };
      });
  }
}
