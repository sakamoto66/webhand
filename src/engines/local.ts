/**
 * A browser a command serves over CDP (a binary such as Lightpanda, or `docker run`). A daemon runs the command and
 * holds the connection for the session, because some of them drop their pages when a CDP connection ends (see
 * ipc/daemon.ts). It has no window and no saved profile.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { DEFAULT_VIEWPORT } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import type { State } from "../storage/state.ts";
import { browserEnv, expand, type LocalDef } from "./config.ts";
import { attachDaemon, startDaemonSession } from "./daemon-session.ts";
import { freePort, isFile, stopLocal, which } from "./process.ts";
import { type Engine, rejectWindowAndProfile, type StartOptions } from "./types.ts";

/** What one session's command is given: its port and a name of its own. */
interface Instance {
  port: number;
  id: string;
}

/** `${VAR}` and then {port} and {id}. */
function fill(value: string, env: NodeJS.ProcessEnv, instance: Instance): string {
  return expand(value, env).replaceAll("{port}", String(instance.port)).replaceAll("{id}", instance.id);
}

export function localCommand(def: LocalDef, instance: Instance) {
  const env = browserEnv(def);
  const filled = (value: string) => fill(value, env, instance);
  return {
    env,
    command: filled(def.command),
    args: (def.args ?? []).map(filled),
    /** null: the Chrome-style debugging port. */
    url: def.url ? filled(def.url) : null,
    stop: def.stop ? { command: filled(def.stop.command), args: (def.stop.args ?? []).map(filled) } : null,
  };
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
    capabilities: { localFiles: false, har: false, explore: false, allowedDomains: def.allowed_domains ?? false },
    async start(options: StartOptions): Promise<State> {
      rejectWindowAndProfile(name, options);
      if (options.signal?.aborted) throw new SessionError(`${name} startup aborted`);
      const instance: Instance = { port: await freePort(), id: randomBytes(4).toString("hex") };
      const { command } = localCommand(def, instance);
      if (!isFile(command) && !which(command)) throw new SessionError(`${command} was not found on PATH`);
      const viewport = options.viewport ?? DEFAULT_VIEWPORT;
      try {
        const state = await startDaemonSession({
          engine: name,
          label: name,
          launch: { def, ...instance },
          viewport,
          startupMs: Math.max(options.startupMs, def.startup_ms ?? 0),
          signal: options.signal,
        });
        return { ...state, browser: def, instance };
      } catch (error) {
        await runStop(def, instance);
        throw error;
      }
    },
    async stop(state: State): Promise<void> {
      await stopLocal(state);
      await runStop(def, state.instance);
    },
    attach: (state, url, view) => attachDaemon(state, url, view),
  };
}
