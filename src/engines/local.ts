/**
 * A browser a command serves over CDP (a binary such as Lightpanda, or `docker run`). A daemon runs the command and
 * holds the connection for the session, because some of them drop their pages when a CDP connection ends (see
 * ipc/daemon.ts). It has a window or a saved profile only when its definition says how to ask for them.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_VIEWPORT } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import { quote } from "../core/format.ts";
import { stateHome } from "../core/workspace.ts";
import { RemoteBrowser } from "../ipc/remote.ts";
import type { State } from "../storage/state.ts";
import { PROFILE_NAME } from "./chrome.ts";
import { browserEnv, expand, type LocalDef } from "./config.ts";
import { attachDaemon, startDaemonSession } from "./daemon-session.ts";
import { freePort, isFile, stopLocal, which } from "./process.ts";
import { type Engine, rejectWindowAndProfile, type StartOptions } from "./types.ts";

/** What one session's command is given: its port and a name of its own. */
interface Instance {
  port: number;
  id: string;
}

/** What the run asked for: a saved profile's folder, and a window. */
export interface Asked {
  folder?: string;
  headed?: boolean;
}

/** `${VAR}` and then {port}, {id} and {cwd} (where uploads come from, which a container has to mount). */
function fill(value: string, env: NodeJS.ProcessEnv, instance: Instance): string {
  return expand(value, env)
    .replaceAll("{port}", String(instance.port))
    .replaceAll("{id}", instance.id)
    .replaceAll("{cwd}", process.cwd());
}

/** `args` with the profile and window arguments where `{profile_args}` and `{headed_args}` stand, else at the end. */
function withAsked(def: LocalDef, asked: Asked): string[] {
  const folder = asked.folder;
  const extra = new Map([
    ["{profile_args}", folder ? (def.profile?.args ?? []).map((arg) => arg.replaceAll("{profile}", folder)) : []],
    ["{headed_args}", asked.headed ? (def.headed?.args ?? []) : []],
  ]);
  const args = def.args ?? [];
  const placed = args.flatMap((arg) => extra.get(arg) ?? [arg]);
  const rest = [...extra].flatMap(([marker, added]) => (args.includes(marker) ? [] : added));
  return [...placed, ...rest];
}

export function localCommand(def: LocalDef, instance: Instance, asked: Asked = {}) {
  const env = browserEnv(def);
  const filled = (value: string) => fill(value, env, instance);
  return {
    env,
    command: filled(def.command),
    args: withAsked(def, asked).map(filled),
    /** null: the Chrome-style debugging port. */
    url: def.url ? filled(def.url) : null,
    stop: def.stop ? { command: filled(def.stop.command), args: (def.stop.args ?? []).map(filled) } : null,
  };
}

/** Saved profiles of one browser, apart from Chrome's and from other browsers'. */
function profilesRoot(name: string): string {
  return join(stateHome(), "browser-profiles", name);
}

function profileFolder(name: string, profile: string): string {
  if (!PROFILE_NAME.test(profile)) throw new SessionError(`Invalid profile name: ${quote(profile)}`);
  const folder = join(profilesRoot(name), profile);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return folder;
}

/** Lets the browser write its profile out before it is killed. A daemon that is gone already is not an error. */
async function closeBrowser(socket: string): Promise<void> {
  try {
    const remote = await RemoteBrowser.connect(socket);
    await remote.closeBrowser().finally(() => remote.close());
  } catch {
    // The window was closed by a person, or the browser is gone.
  }
}

/** Failing to stop is not an error: the thing may be gone already. */
async function runStop(def: LocalDef, instance: Instance): Promise<void> {
  if (!def.stop) return;
  try {
    const { stop, env } = localCommand(def, instance);
    if (!stop) return;
    await new Promise<void>((resolve) => {
      execFile(stop.command, stop.args, { env, timeout: 30_000 }, () => resolve());
    });
  } catch {
    // A variable it needs is not set here.
  }
}

export function localEngine(name: string, def: LocalDef): Engine {
  return {
    id: name,
    label: name,
    daemon: true,
    ...(def.profile ? { profilesRoot: () => profilesRoot(name) } : {}),
    capabilities: {
      // Whether this browser can really do these is what `doctor --browser` tries.
      files: true,
      downloads: true,
      har: true,
      explore: false,
      allowedDomains: def.allowed_domains ?? false,
    },
    async start(options: StartOptions): Promise<State> {
      rejectWindowAndProfile(name, {
        headed: options.headed && !def.headed,
        profile: def.profile ? null : options.profile,
      });
      if (options.signal?.aborted) throw new SessionError(`${name} startup aborted`);
      const instance: Instance = { port: await freePort(), id: randomBytes(4).toString("hex") };
      const { command } = localCommand(def, instance);
      if (!isFile(command) && !which(command)) throw new SessionError(`${command} was not found on PATH`);
      const viewport = options.viewport ?? DEFAULT_VIEWPORT;
      const asked: Asked = {
        ...(options.profile ? { folder: profileFolder(name, options.profile) } : {}),
        ...(options.headed ? { headed: true } : {}),
      };
      try {
        const state = await startDaemonSession({
          engine: name,
          label: name,
          launch: { def, ...instance, ...asked },
          viewport,
          startupMs: Math.max(options.startupMs, def.startup_ms ?? 0),
          signal: options.signal,
        });
        return { ...state, headed: options.headed, saved_profile: options.profile, browser: def, instance };
      } catch (error) {
        await runStop(def, instance);
        throw error;
      }
    },
    async stop(state: State): Promise<void> {
      if (state.saved_profile) await closeBrowser(state.socket);
      // state.profile is the daemon's socket folder, which goes; the saved profile's folder is elsewhere and stays.
      await stopLocal({ ...state, saved_profile: null });
      await runStop(def, state.instance);
    },
    harTarget: (state) => ({ def, ...(state.instance as Instance) }),
    attach: (state, url, view) => attachDaemon(state, url, view),
  };
}
