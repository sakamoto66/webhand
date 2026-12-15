/**
 * Session & browser lifecycle runtime shared by MCP (in-process persistent drivers) and CLI (attach per command).
 */

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import * as agent from "../agent/index.ts";
import { Browser, type ViewChoice } from "../browser/index.ts";
import { CliExit, deps, getContext, type Hooks } from "../commands/context.ts";
import { stamp } from "../core/format.ts";
import { isDir } from "../core/fs.ts";
import { logOnce, Recorder, safeUrl } from "../core/metrics.ts";
import { type Page, type Policy, PolicyError, type Value } from "../core/types.ts";
import * as workspace from "../core/workspace.ts";
import { chooseEngine, engineFor } from "../engines/index.ts";
import { dedupe, type Finding, isDeadEnd, plainUrl } from "../explore.ts";
import type { Driver } from "../ipc/remote.ts";
import { actionSpace } from "../policies/base.ts";
import { loadPlaybook, type Playbook } from "../storage/playbook.ts";
import * as session from "../storage/session.ts";

/** Live in-process drivers kept open across calls when running inside `webhand mcp`. */
const liveDrivers = new Map<string, Driver>();
let persistentMode = false;

/** Verify hooks captured at `browser_do` time per session, replayed by the MCP-exit fallback close. */
const sessionHooks = new Map<string, Hooks>();
/** First page a session saw close itself (not our own close), per session, for the run_end evidence. */
const pageClosedInfo = new Map<string, { url: string }>();

export function rememberSessionHooks(id: string, hooks?: Hooks): void {
  if (!hooks?.verify && !hooks?.task) return;
  sessionHooks.set(id, hooks);
}

export function sessionHooksFor(id: string): Hooks | undefined {
  return sessionHooks.get(id);
}

export function forgetSessionHooks(id: string): void {
  sessionHooks.delete(id);
}

export function markPageClosed(id: string, url: string): void {
  if (!pageClosedInfo.has(id)) pageClosedInfo.set(id, { url });
}

export function pageClosedFor(id: string): { url: string } | undefined {
  return pageClosedInfo.get(id);
}

export function forgetPageClosed(id: string): void {
  pageClosedInfo.delete(id);
}

export function liveSessionIds(): string[] {
  return [...liveDrivers.keys()];
}

export function enablePersistentMode(on = true): void {
  persistentMode = on;
}

export function isPersistentMode(): boolean {
  return persistentMode;
}

function sessionId(given?: string): string {
  return given?.trim() || session.DEFAULT_ID;
}

export function useSession(given?: string): string {
  const id = sessionId(given);
  session.use(id);
  return id;
}

export function requireActiveSession(given?: string): session.State {
  const id = useSession(given);
  const state = session.load();
  if (!state) {
    throw new CliExit(`No active session "${id}". Start one with browser_do / webhand do.`);
  }
  getContext().log = state.log;
  return state;
}

export function defaultLog(name: string): string {
  const customLog = process.env.WEBHAND_LOG?.trim();
  if (customLog) return resolve(customLog);
  const runs = join(workspace.home(), "runs");
  if (isDir(runs)) chmodSync(runs, 0o700);
  return join(runs, `${stamp()}-${randomBytes(3).toString("hex")}`, `${name}.jsonl`);
}

export function harPathForLog(logPath: string): string {
  return join(dirname(logPath), `${basename(logPath, ".jsonl")}.har`);
}

function screenshotsDirForLog(logPath: string): string {
  return join(dirname(logPath), `${basename(logPath, ".jsonl")}-screenshots`);
}

/** Returns output artifact paths (`har`, `screenshots`) enabled on `state` or via `WEBHAND_SCREENSHOTS=1`. */
export function sessionArtifacts(state: { log?: unknown; har?: unknown; screenshots?: unknown }): {
  har?: string;
  screenshots?: string;
} {
  const harObj = state.har && typeof state.har === "object" ? (state.har as { path?: unknown }) : null;
  const har = typeof harObj?.path === "string" ? harObj.path : undefined;
  const shotsEnabled =
    typeof state.screenshots === "boolean" ? state.screenshots : process.env.WEBHAND_SCREENSHOTS === "1";
  const screenshots =
    shotsEnabled && typeof state.log === "string" && state.log ? screenshotsDirForLog(state.log) : undefined;
  return {
    ...(har ? { har } : {}),
    ...(screenshots ? { screenshots } : {}),
  };
}

export function loggable(plan: { values: Value[]; files?: Value[] }): Value[] {
  return [...plan.values, ...(plan.files ?? [])];
}

export function jevDiagnostic(error: Error): { jev?: Record<string, unknown> } {
  return error instanceof PolicyError && error.diagnostic ? { jev: error.diagnostic } : {};
}

export function resolveEngine(
  options: { engine?: string; chrome?: string; headed?: boolean; profile?: string | null } = {},
): string {
  const raw =
    options.engine ||
    (options.chrome === "windows"
      ? "chrome:windows"
      : options.chrome === "linux"
        ? "chrome"
        : process.env.WEBHAND_ENGINE || "auto");
  return chooseEngine(raw, { headed: Boolean(options.headed), profile: options.profile ?? null });
}

export async function attachDriver(
  state: session.State,
  url: string | null = null,
  view?: ViewChoice | null,
): Promise<{ driver: Driver; release: () => Promise<void> }> {
  const id = session.id();
  if (persistentMode && liveDrivers.has(id)) {
    const existing = liveDrivers.get(id) as Driver;
    if (view !== undefined) existing.view = view;
    if (url && existing.goto) await existing.goto(url);
    return { driver: existing, release: async () => {} };
  }
  const engineId = state.engine ?? (state.cdp ? "cloudflare:chrome" : state.socket ? "lightpanda" : "chrome");
  const onPageClosed = (closedUrl: string) => {
    if (closedUrl === "about:blank") return;
    markPageClosed(id, closedUrl);
    if (typeof state.log === "string" && state.log) logOnce(state.log, "page_closed", { url: safeUrl(closedUrl) });
  };
  const driver = await engineFor(engineId).attach(
    state,
    url,
    view,
    (count) => {
      logOnce(state.log, "stuck_tabs_closed", { count });
    },
    onPageClosed,
  );
  if (persistentMode) {
    liveDrivers.set(id, driver);
    return { driver, release: async () => {} };
  }
  return {
    driver,
    release: async () => {
      await driver.close();
    },
  };
}

export async function detachPersistentDriver(id: string): Promise<void> {
  const driver = liveDrivers.get(id);
  if (!driver) return;
  liveDrivers.delete(id);
  await driver.close().catch(() => {});
}

export async function closeAllPersistentSessions(): Promise<void> {
  const entries = [...liveDrivers.keys()];
  for (const id of entries) {
    await detachPersistentDriver(id);
    session.use(id);
    const state = session.load();
    if (state) {
      await session.stopChrome(state).catch(() => {});
      session.clear();
    }
  }
}

export function recordFindings(state: session.State, browser: Driver, recorder: Recorder): Finding[] {
  if (!state.explore) return [];
  const raw = browser instanceof Browser ? browser.takeFindings() : [];
  if (state.page && isDeadEnd(state.page)) {
    raw.push({
      signal: "dead_end",
      url: plainUrl(state.page.url),
      detail: "",
    });
  }
  const existing: Finding[] = state.explore.findings ?? [];
  const existingKeys = new Set(existing.map((f) => `${f.signal}|${f.url}|${f.detail}`));
  const uniqueRaw = dedupe(raw).filter((f) => !existingKeys.has(`${f.signal}|${f.url}|${f.detail}`));
  if (uniqueRaw.length) {
    const step = agent.executed(state.history).length;
    for (const f of uniqueRaw) {
      recorder.event("finding", { signal: f.signal, url: f.url, detail: f.detail, step });
    }
    state.explore.findings = [...existing, ...uniqueRaw];
  }
  return uniqueRaw;
}

export function exploreActionsLeft(state: session.State): number | null {
  if (!state.explore) return null;
  return Math.max(0, state.explore.max_total - agent.executed(state.history).length);
}

/** Compact visible elements formatter for host LLM (omits offscreen unless requested, supports query filter). */
export function compactElements(
  page: Page,
  options: { all?: boolean; query?: string; maxOptions?: number } = {},
): { items: string[]; total: number } {
  const [elements, , controls] = actionSpace(page.actions ?? []);
  const all = options.all ?? false;
  const maxOptions = options.maxOptions ?? 8;
  const needle = options.query?.trim().toLowerCase() ?? "";
  const matched = elements.filter((el) => {
    if (!all && el.at && el.at !== "in view") return false;
    if (!needle) return true;
    const hay =
      `${el.role ?? ""} ${el.label ?? ""} ${el.value ?? ""} ${el.placeholder ?? ""} ${el.context ?? ""}`.toLowerCase();
    return needle.split(/\s+/).every((tok) => hay.includes(tok));
  });
  const items = matched.map((el) => {
    const parts = [`[${el.index}]`];
    if (el.role) parts.push(String(el.role));
    parts.push(JSON.stringify(String(el.label ?? "")));
    if (el.value !== undefined && el.value !== "") parts.push(`val=${JSON.stringify(String(el.value))}`);
    if (el.checked !== undefined) parts.push(`checked=${String(el.checked)}`);
    if (el.at && el.at !== "in view") parts.push(`(${el.at})`);
    if (Array.isArray(el.options) && el.options.length) {
      const shown = el.options
        .slice(0, maxOptions)
        .map((o: { index: string; label: string }) => `${o.index}:${o.label}`);
      const more = el.options.length > maxOptions ? `, +${el.options.length - maxOptions}` : "";
      parts.push(`opts=[${shown.join(", ")}${more}]`);
    }
    if (Array.isArray(el.operations) && el.operations.length) parts.push(`(${el.operations.join("/")})`);
    return parts.join(" ");
  });
  for (const [op, ctrl] of controls) {
    if (!/^SCROLL_AREA_\d+_(UP|DOWN)$/.test(op)) continue;
    const label = String(ctrl.label ?? op);
    if (needle && !needle.split(/\s+/).every((tok) => `${op} ${label}`.toLowerCase().includes(tok))) continue;
    items.push(`[scroll] ${op} ${JSON.stringify(label)}`);
  }
  return { items, total: elements.length };
}

/** Compact visible page text, optionally capped to avoid blowing host context. */
export function compactPageText(page: Page, maxChars = 4000): string {
  const raw = typeof page?.text === "string" ? page.text.trim() : "";
  const readText = typeof page?.read?.text === "string" ? page.read.text.trim() : "";
  const combined = readText && !raw.includes(readText.slice(0, 80)) ? `${raw}\n\n[READ]\n${readText}`.trim() : raw;
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars)}\n...(${combined.length - maxChars} chars truncated; use browser_read extract)`;
}

const SECRET_FILE = /(^\.env(\.|$)|id_rsa|id_ed25519|\.pem$|\.key$|credentials|secrets?\.json$)/i;

/** Ensures an upload path exists, is inside the current workspace, and is not a common secret file. */
export function validateUploadPath(rawPath: string, cwd = process.cwd()): string {
  const abs = resolve(cwd, rawPath);
  if (!existsSync(abs)) throw new CliExit(`Upload file not found: ${rawPath}`);
  const root = realpathSync(cwd);
  const real = realpathSync(abs);
  const rel = relative(root, real);
  if (rel.startsWith("..") || rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) {
    throw new CliExit(`Upload file must be inside the current working directory: ${rawPath}`);
  }
  if (SECRET_FILE.test(basename(real))) {
    throw new CliExit(`Refusing to upload potential secret file: ${basename(real)}`);
  }
  return real;
}

export function createPolicy(): Policy {
  return deps.policy();
}

/** Runs `fn` with a fresh policy and log Recorder, guaranteeing cleanup in `finally`. */
export async function withPolicyRecorder<T>(
  logPath: string,
  fn: (policy: Policy, recorder: Recorder) => Promise<T>,
): Promise<T> {
  const policy = createPolicy();
  const recorder = new Recorder(logPath);
  try {
    return await fn(policy, recorder);
  } finally {
    recorder.close();
    await policy.close?.();
  }
}

/** Loads a playbook by id and enforces draft-approval and optional production read-only gates. */
export function loadCheckedPlaybook(
  id: string,
  options: { allowDraft?: boolean; draftMessage: string; production?: boolean },
): Playbook {
  const pb = loadPlaybook(id);
  if (!pb) throw new CliExit(`Playbook not found: ${id}`);
  if (pb.status !== "approved" && !options.allowDraft) {
    throw new CliExit(options.draftMessage.replace("{id}", pb.id));
  }
  if (options.production && pb.mode !== "read_only") {
    throw new CliExit(`Playbook "${pb.id}" is not read_only and is refused with production=true.`);
  }
  return pb;
}

export function getHooks(override?: Hooks): Hooks {
  return override ?? getContext().hooks;
}
