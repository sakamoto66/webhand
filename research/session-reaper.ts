/**
 * Stops the browser of a research run that never reaches finish: only finish closes the detached browser. The batch
 * calls reapSession after it closes a run's pane. For runs nothing cleans up (a killed batch, a closed tab, an
 * abandoned interactive run), each browser a research command opens gets a watcher,
 * `node research/session-reaper.ts watch ...`, that stops the browser once the session has been idle for a while and
 * then exits. Only a process whose command line names the session's own profile folder or socket is stopped; the
 * session and its logs are left as they are. A HAR recorder is asked to flush with SIGTERM first (it saves on
 * SIGTERM and when its browser goes away): its path is unique to its run, so a late save cannot overwrite
 * another run's file.
 *
 * A watcher stays for every open browser, so only light modules are imported up front, and the rest when needed.
 */

import { execFileSync, spawn } from "node:child_process";
import { readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { IO } from "../src/cli.ts";
import type { Hooks } from "../src/commands/context.ts";
import { fileFor, id as sessionId, use as useSession } from "../src/storage/session-paths.ts";
import type { State } from "../src/storage/state.ts";

// The same limit as the research web server's. WIZ_BROWSER_RESEARCH_SESSION_IDLE_MS shortens it for tests.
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
function ownsBrowser(state: State): boolean {
  const args = commandLine(state.pid);
  // A `local` browser's command names the port it was given; a Chrome names its profile folder.
  if (state.instance) return new RegExp(`(^|\\D)${Number(state.instance.port)}(\\D|$)`).test(args);
  if (typeof state.profile !== "string" || !state.profile) return false;
  // Windows Chrome is given the Windows form of the path; only its last part is the same.
  if (state.chrome === "windows") return names(args, `--user-data-dir=.*\\\\${escaped(basename(state.profile))}`);
  return names(args, `--user-data-dir=${escaped(state.profile)}`);
}

const ownsRecorder = (state: State) =>
  Boolean(state.har?.socket) && names(commandLine(state.har.pid), escaped(state.har.socket));

/**
 * The HAR recorders of the session's browser. A session `start` has not saved yet names none, so they are found by the
 * browser's debugging port, which no other browser holds while this one runs.
 */
function recorders(state: State): { pid: number; socket: string }[] {
  if (state.har) return ownsRecorder(state) ? [state.har] : [];
  if (!state.port || !ownsBrowser(state)) return [];
  const recorder = new RegExp(`har/daemon\\.[tj]s (\\S+) ${Number(state.port)} `);
  return execFileSync("ps", ["-ww", "-eo", "pid=,args="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const socket = recorder.exec(line)?.[1];
      return socket ? [{ pid: Number.parseInt(line, 10), socket }] : [];
    });
}

/**
 * Asks the session's HAR recorder to flush (SIGTERM; it saves on SIGTERM and when the browser goes away), then
 * stops its browser. SIGKILL only if the recorder does not exit after the flush grace period.
 */
export async function reapSession(state: State, options: { flushGraceMs?: number } = {}): Promise<void> {
  const { stopChrome } = await import("../src/storage/session.ts");
  const { exited } = await import("../src/engines/process.ts");
  const flushGraceMs = options.flushGraceMs ?? 5000;
  for (const { pid, socket } of recorders(state)) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // Already gone.
    }
    if (!(await exited(pid, flushGraceMs))) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Already gone.
      }
      await exited(pid, 2000);
    }
    rmSync(dirname(socket), { recursive: true, force: true });
  }
  if (ownsBrowser(state)) await stopChrome(state);
}

function readState(file: string): State | null {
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
async function watch(id: string, file: string, launched: State, idleMs: number): Promise<void> {
  useSession(id);
  const started = Date.now();
  let saved = false;
  /** The session as it is now (before `start` saves it, what was launched); null when there is nothing to watch. */
  const current = (): State | null => {
    const state = readState(file);
    const mine = state?.pid === launched.pid && state?.profile === launched.profile;
    if (mine) saved = true;
    else if (saved) return null;
    const watched = mine && state ? state : launched;
    return ownsBrowser(watched) || ownsRecorder(watched) ? watched : null;
  };
  const idle = (state: State) => Date.now() - Math.max(started, modified(file), modified(state.log)) >= idleMs;
  for (;;) {
    await delay(Math.min(idleMs / 4, POLL_MS));
    const seen = current();
    if (!seen) return;
    if (!idle(seen)) continue;
    const { lock } = await import("../src/storage/session.ts");
    let release: () => void;
    try {
      release = lock(); // Held by a command that is running; then the session is not idle.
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

export function spawnWatcher(launched: State, sid?: string): void {
  // The id and file are captured explicitly by callers (falling back to global id for legacy CLI calls).
  const id = sid ?? sessionId();
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), "watch", id, fileFor(id, "session", ".json"), JSON.stringify(launched)],
    { detached: true, stdio: "ignore" },
  );
  child.on("error", () => {});
  child.unref();
}

/**
 * runCommand() for a research command that may open a browser: leaves a watcher as soon as the browser is
 * up, so one is there even when the command is killed during `--run`. Nothing is printed.
 */
export async function startWatched(argv: string[], io: IO | undefined, hooks: Hooks = {}): Promise<number> {
  const { runCommand } = await import("./cli/run.ts");
  return runCommand(argv, io, {
    ...hooks,
    beforeStart: async (launched, sid) => {
      spawnWatcher(launched, sid);
      await hooks.beforeStart?.(launched, sid);
    },
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, id, file, launched] = process.argv.slice(2);
  if (command !== "watch" || !launched) throw new Error("usage: node research/session-reaper.ts watch ID FILE STATE");
  await watch(id, file, JSON.parse(launched), Number(process.env.WIZ_BROWSER_RESEARCH_SESSION_IDLE_MS) || IDLE_MS);
}
