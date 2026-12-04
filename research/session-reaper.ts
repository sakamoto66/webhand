/**
 * Stops the browser of a research run that never reaches finish: only finish closes the detached browser. The batch
 * calls reapSession after it closes a run's pane. For runs nothing cleans up (a killed batch, a closed tab, an
 * abandoned interactive run), each browser a research command opens gets a watcher, `node research/session-reaper.ts watch ...`, that
 * stops the browser once the session has been idle for a while and then exits. Only a process whose command line
 * names the session's own profile folder or socket is stopped; the session and its logs are left as they are.
 */

import { execFileSync, spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type IO, main } from "../src/cli.ts";
import type { Hooks } from "../src/commands/context.ts";
import { stopHarRecorder } from "../src/har/session.ts";
import * as session from "../src/storage/session.ts";
import { file as sessionFile } from "../src/storage/session-paths.ts";

// The same limit as the research web server's. WEBHAND_RESEARCH_SESSION_IDLE_MS shortens it for tests.
const IDLE_MS = 30 * 60_000;
const POLL_MS = 5_000;

function commandLine(pid: unknown): string {
  if (!Number.isInteger(pid) || (pid as number) <= 1) return "";
  try {
    return execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return ""; // No such process.
  }
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = (args: string, pattern: string) => new RegExp(`(^|\\s)${pattern}(\\s|$)`).test(args);

/** Whether the session's pid is still the process this session started, not another one that got the number. */
function ownsBrowser(state: session.State): boolean {
  const args = commandLine(state.pid);
  // A daemon engine's process names the session's socket; a local browser names its profile folder.
  if (typeof state.socket === "string") return names(args, escaped(state.socket));
  if (typeof state.profile !== "string" || !state.profile) return false;
  // Windows Chrome is given the Windows form of the path; only its last part is the same.
  if (state.chrome === "windows") return names(args, `--user-data-dir=.*\\\\${escaped(basename(state.profile))}`);
  return names(args, `--user-data-dir=${escaped(state.profile)}`);
}

const ownsRecorder = (state: session.State) =>
  Boolean(state.har?.socket) && names(commandLine(state.har.pid), escaped(state.har.socket));

/** Stops the session's HAR recorder, which saves the HAR, and then its browser. */
export async function reapSession(state: session.State): Promise<void> {
  let harError: string | undefined;
  if (ownsRecorder(state)) harError = (await stopHarRecorder(state.har)).error;
  if (ownsBrowser(state)) await session.stopChrome(state);
  if (harError) throw new Error(`HAR recorder: ${harError}`);
}

function readState(file: string): session.State | null {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

const modified = (file: unknown) =>
  typeof file === "string" ? (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) : 0;

/**
 * Watches one session's browser until the session ends (finish, or another browser under the same id) or the browser
 * is gone, and stops it when neither the session nor its log has changed for idleMs and no command holds its lock.
 */
async function watch(id: string, file: string, launched: session.State, idleMs: number): Promise<void> {
  session.use(id);
  const started = Date.now();
  let saved = false;
  /** The session as it is now (before `start` saves it, what was launched); null when there is nothing to watch. */
  const current = (): session.State | null => {
    const state = readState(file);
    const mine = state?.pid === launched.pid && state?.profile === launched.profile;
    if (mine) saved = true;
    else if (saved) return null;
    const watched = mine && state ? state : launched;
    return ownsBrowser(watched) || ownsRecorder(watched) ? watched : null;
  };
  const idle = (state: session.State) => Date.now() - Math.max(started, modified(file), modified(state.log)) >= idleMs;
  for (;;) {
    await delay(Math.min(idleMs / 4, POLL_MS));
    const seen = current();
    if (!seen) return;
    if (!idle(seen)) continue;
    let release: () => void;
    try {
      release = session.lock(); // Held by a command that is running; then the session is not idle.
    } catch {
      continue;
    }
    try {
      const state = current();
      if (!state) return;
      if (!idle(state)) continue;
      await reapSession(state);
      return;
    } finally {
      release();
    }
  }
}

function spawnWatcher(launched: session.State): void {
  // The id and file are those `start` is working on: main() has chosen them.
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), "watch", session.id(), sessionFile("session", ".json"), JSON.stringify(launched)],
    { detached: true, stdio: "ignore" },
  );
  child.on("error", () => {});
  child.unref();
}

/**
 * main() for a research command that may open a browser (`start`, `query`): leaves a watcher as soon as the browser is up, so one is there even when the command
 * is killed during `--run`. Nothing is printed.
 */
export function startWatched(argv: string[], io: IO | undefined, hooks: Hooks = {}): Promise<number> {
  return main(argv, io, {
    ...hooks,
    beforeStart: async (launched) => {
      spawnWatcher(launched);
      await hooks.beforeStart?.(launched);
    },
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, id, file, launched] = process.argv.slice(2);
  if (command !== "watch" || !launched) throw new Error("usage: node research/session-reaper.ts watch ID FILE STATE");
  await watch(id, file, JSON.parse(launched), Number(process.env.WEBHAND_RESEARCH_SESSION_IDLE_MS) || IDLE_MS);
}
