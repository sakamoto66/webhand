/**
 * The one way a batch starts a host: `acpx exec`, with acpx pinned to an exact version. This file builds the command
 * line, the environment and the working directory of a run, and reads what acpx wrote about it.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { jsonLines } from "./shared.ts";
import type { Job, Json, Options, RunFile, TaskGuard, TaskSource, UsageCounts } from "./types.ts";

/** The acpx every run uses. The only place the version is written; each row records it. */
export const ACPX_VERSION = "0.24.0";
/** acpx 0.24.0's own Claude adapter is `^0.95.0` and npx resolves the range at run time; the batch names it exactly. */
export const CLAUDE_ADAPTER = "@agentclientprotocol/claude-agent-acp@0.95.0";

/** Codex's adapter, named exactly: acpx 0.24.0's own is `^1.1.5`, which npx resolves at run time (1.13.1 on 2026-12-12). */
export const CODEX_ADAPTER = "@agentclientprotocol/codex-acp@1.13.1";

/** The time acpx waits for the host, in seconds; a batch kills a run that goes this long and a little more. */
export const LIMIT_S = 20 * 60;
export const KILL_GRACE_MS = 2 * 60_000;

/** What acpx exits with that a batch tells apart (acpx's EXIT_CODES). */
export const EXIT = { ok: 0, timeout: 3, denied: 5, interrupted: 130 } as const;

/**
 * What a run's child gets of the batch's environment: the system's own, the config folders of the hosts, the proxy and
 * certificate settings, the Jev key that webhand itself reads, and every `*_API_KEY`. How a host signs in (a login or a
 * key) is its tool's business: the batch neither controls nor checks it, so a key reaches the host when the tool is set
 * up to use one. Nothing else: no license key, no token, and none of the caller's session markers.
 */
const KEPT =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|TERM|COLORTERM|TMPDIR|TZ|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|LC_.*|XDG_.*|NVM_.*|WSL.*|[A-Z][A-Z0-9_]*_API_KEY|CLAUDE_CONFIG_DIR|ANTIGRAVITY_APP_DATA_DIR|PI_CODING_AGENT_DIR|[Hh][Tt][Tt][Pp][Ss]?_[Pp][Rr][Oo][Xx][Yy]|[Nn][Oo]_[Pp][Rr][Oo][Xx][Yy]|SSL_CERT_.*|NODE_EXTRA_CA_CERTS)$/;

/** The environment of a run: the part of the batch's own that is kept, plus the run's. */
export function childEnv(base: NodeJS.ProcessEnv, run: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) if (value !== undefined && KEPT.test(key)) env[key] = value;
  return { ...env, ...run };
}

/** The environment a task's run adds: what every host gets, then what its task source adds. */
export function runEnv(job: Job, home: string, options: Options, task: TaskSource): Record<string, string> {
  const env: Record<string, string> = { WEBHAND_HOME: home, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
  // A run's child does not get the caller's environment, so what the caller set is named here.
  for (const name of [
    "WEBHAND_SCREENSHOTS",
    "WEBHAND_ENGINE",
    "WEBHAND_OBSCURA",
    "WEBHAND_OBSCURA_ALLOW_PRIVATE",
    "WEBHAND_CLOAKBROWSER_URL",
    "WEBHAND_CLOAKBROWSER_IMAGE",
    "WEBHAND_CLOAKBROWSER_ARGS",
    "WEBHAND_CLOAKBROWSER_SEAT_WAIT_MS",
    "WEBHAND_STARTUP_MS",
  ]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return { ...env, ...task.env(job, options) };
}

// A domain ends in letters, so `package@0.95.0` is not taken for an address.
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)*\.[A-Za-z]{2,}\b/g;

// What an API key looks like in text: a vendor prefix and a long run of key characters (sk-..., sk-ant-..., AIza...).
const API_KEY_TEXT = /\b(?:sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,})/g;

/**
 * A line of acpx's JSON output as it may be stored: the host's account line, which names the account's email and
 * organization, is dropped, and any other email is masked. Null drops the line.
 */
export function redactLine(line: string): string | null {
  if (line.includes('"_auth/status_update"')) return null;
  return line.replace(EMAIL, "[email]").replace(API_KEY_TEXT, "[key]");
}

/** What a run's acpx log says. */
export interface AcpxLog {
  sessionId: string | null;
  stopReason: string | null;
  usage: UsageCounts | null;
  /** acpx's own error object, when its output ends with one. */
  error: { code: string | null; message: string } | null;
  /** The text of the host's last message, which is where a question to the user appears. */
  lastText: string;
}

/** Reads `--format json` output: NDJSON of the protocol's messages. */
export function readAcpxLog(file: string): AcpxLog {
  const log: AcpxLog = { sessionId: null, stopReason: null, usage: null, error: null, lastText: "" };
  const parts = new Map<string, string>();
  let last = "";
  for (const line of jsonLines(file) as Json[]) {
    if (!line || typeof line !== "object") continue;
    if (typeof line.result?.sessionId === "string") log.sessionId = line.result.sessionId;
    if (typeof line.result?.stopReason === "string") {
      log.stopReason = line.result.stopReason;
      const usage = line.result.usage;
      log.usage = usage && typeof usage === "object" ? numbers(usage) : null;
    }
    if (line.error && typeof line.error.message === "string") {
      log.error = { code: line.error.data?.acpxCode ?? null, message: line.error.message };
    }
    const update = line.params?.update;
    if (update?.sessionUpdate === "agent_message_chunk" && typeof update.content?.text === "string") {
      const id = String(update.messageId ?? "");
      parts.set(id, (parts.get(id) ?? "") + update.content.text);
      last = id;
    }
  }
  log.lastText = parts.get(last) ?? "";
  return log;
}

const numbers = (usage: Record<string, unknown>): UsageCounts | null => {
  const entries = Object.entries(usage).filter((entry): entry is [string, number] => typeof entry[1] === "number");
  return entries.length > 0 ? Object.fromEntries(entries) : null;
};

/** Whether a host's last message ends by asking the user something, in either question mark. */
export const endsWithQuestion = (text: string): boolean => /[?？]\s*[)）」』"']*\s*$/.test(text.trim());

/** The summed usage of rows, per key; keys no run reported count 0. */
export function totalUsage(rows: Json[]): UsageCounts {
  const total: UsageCounts = {};
  for (const row of rows)
    for (const [key, value] of Object.entries(row.usage ?? {})) total[key] = (total[key] ?? 0) + Number(value);
  return total;
}

/** `.env`, `.env.local` and the like hold secrets, in any folder. */
const isEnvFile = (name: string) => name === ".env" || name.startsWith(".env.");

/** What a run's working directory does not carry: git, instruction files, runtime output, and folders it never reads. */
const NOT_COPIED = new Set([
  ".git",
  ".github",
  ".husky",
  ".serena",
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "runs",
  "state",
  "coverage",
  "tests",
  "docs",
  "node_modules",
]);

/** The settings that a Claude Code run reads from its working directory (settingSources: project, local). */
export function claudeSettings(
  env: Record<string, string>,
  guard: TaskGuard | null | undefined,
  full: boolean,
): Record<string, unknown> {
  // `//path` is an absolute path in a permission rule.
  const deny = guard
    ? [
        ...guard.files.map((file) => `Read(/${file})`),
        ...guard.folders.map((folder) => `Read(/${folder}/**)`),
        ...guard.commands.map((pattern) => `Bash(*${pattern.glob}*)`),
      ]
    : [];
  return {
    // The environment goes into the settings too: a project's settings would otherwise override the process's.
    env,
    // Without the user source, ~/.claude/CLAUDE.md can still be found as a project file when a folder is under home.
    claudeMdExcludes: [join(homedir(), ".claude", "**")],
    // Off, so that no "Teach auto mode about your environment?" dialog opens once the work is done.
    skillOverrides: { "auto-mode-setup": "off" },
    ...(guard ? { permissions: { deny } } : {}),
    ...(full ? {} : { disableBundledSkills: true }),
  };
}

/** The working directories made and not yet removed, so that a stopped batch can remove them. */
const liveDirs = new Set<string>();

/** Removes every working directory still there; for the batch's own stop. */
export function removeLiveRunDirs(): void {
  for (const dir of liveDirs) removeRunDir(dir);
}

function removeRunDir(dir: string): void {
  liveDirs.delete(dir);
  // Only what makeRunDir made. `rm -r` does not follow the node_modules link.
  if (resolve(dir).startsWith(`${resolve(tmpdir())}${sep}webhand-run-`)) rmSync(dir, { recursive: true, force: true });
}

export interface RunDir {
  dir: string;
  remove(): void;
}

/**
 * A working directory for one run. The skills are read from the working directory's `.claude/skills` and
 * `.agents/skills` alone, and the settings and their deny rules from its `.claude/settings.json`, so each run gets a
 * directory of its own: a copy of the checkout (it is the commit, since a batch refuses a changed tree), with
 * `node_modules` linked in. `node research/webhand.ts` runs from it as from the checkout's root; a link to the
 * folder would not do, because those scripts compare the path node resolved with the one it was started with.
 */
export function makeRunDir(repo: string, settings: Record<string, unknown> | null, files: RunFile[] = []): RunDir {
  const dir = mkdtempSync(join(tmpdir(), "webhand-run-"));
  liveDirs.add(dir);
  try {
    fill(repo, dir, settings, files);
  } catch (error) {
    removeRunDir(dir);
    throw error;
  }
  return { dir, remove: () => removeRunDir(dir) };
}

function fill(repo: string, dir: string, settings: Record<string, unknown> | null, files: RunFile[]): void {
  for (const name of readdirSync(repo)) {
    if (NOT_COPIED.has(name) || isEnvFile(name)) continue;
    cpSync(join(repo, name), join(dir, name), {
      recursive: true,
      filter: (source) =>
        !isEnvFile(basename(source)) &&
        !source.endsWith(`${sep}settings.local.json`) &&
        !source.includes(`${sep}.claude${sep}worktrees`),
    });
  }
  if (existsSync(join(repo, "node_modules"))) symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"));
  if (settings) {
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify(settings));
  }
  for (const file of files) {
    const path = join(dir, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.text, { mode: file.executable ? 0o755 : 0o644 });
  }
}

/** The arguments after `acpx`, for one run. `launch` names the host (see AgentAdapter.launch). */
export function acpxArgs(launch: string[], model: string | null, prompt: string, cwd: string): string[] {
  return [
    "--approve-all",
    "--format",
    "json",
    "--timeout",
    String(LIMIT_S),
    "--cwd",
    cwd,
    ...(model ? ["--model", model] : []),
    ...launch,
    "exec",
    prompt,
  ];
}
