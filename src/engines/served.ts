/**
 * An engine (Lightpanda, Obscura) has no window and no profile, and drops its pages when a CDP connection ends. A
 * daemon runs it and holds the connection for the session; commands reach the page through state.socket (see
 * ipc/daemon.ts, ipc/remote.ts). Asks for a saved profile or a window fail here rather than being quietly dropped.
 */

import { DEFAULT_VIEWPORT } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import type { State } from "../storage/state.ts";
import { attachDaemon, startDaemonSession } from "./daemon-session.ts";
import { freePort, isFile, stopLocal, which } from "./process.ts";
import { type Engine, rejectWindowAndProfile, type StartOptions } from "./types.ts";

/** Where the binary is: the given environment variable when it names a file, else PATH. */
function binary(command: string, variable?: string): string | null {
  const given = variable ? process.env[variable] : undefined;
  return given && isFile(given) ? given : which(command);
}

export function servedEngine(spec: {
  id: string;
  label: string;
  /** An environment variable that names the binary (Obscura's release archive is not installed anywhere). */
  binaryVariable?: string;
  serve: NonNullable<Engine["serve"]>;
  /** The engine's CDP Fetch pauses every document request, redirect hops included (see browser/document-guard.ts). */
  guardsDocuments?: boolean;
}): Engine {
  return {
    id: spec.id,
    label: spec.label,
    capabilities: {
      localFiles: false,
      har: false,
      explore: false,
      allowedDomains: spec.guardsDocuments ?? false,
    },
    serve: spec.serve,
    async start(options: StartOptions): Promise<State> {
      rejectWindowAndProfile(spec.label, options);
      if (options.signal?.aborted) throw new SessionError(`${spec.label} startup aborted`);
      const executable = binary(spec.id, spec.binaryVariable);
      if (!executable) throw new SessionError(`${spec.id} was not found on PATH`);
      const viewport = options.viewport ?? DEFAULT_VIEWPORT;
      const port = await freePort();
      return startDaemonSession({
        engine: spec.id,
        label: spec.label,
        target: [executable, String(port)],
        viewport,
        startupMs: options.startupMs,
        signal: options.signal,
      });
    },
    stop: stopLocal,
    attach: (state, url, view) => attachDaemon(state, url, view),
  };
}
