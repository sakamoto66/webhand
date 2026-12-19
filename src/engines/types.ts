/** What an engine is: how it starts, stops, attaches, and what capabilities it supports. */

import type { PageClosedInfo, ViewChoice, Viewport } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import type { Driver } from "../ipc/remote.ts";
import type { State } from "../storage/state.ts";
import type { LocalDef } from "./config.ts";

export interface StartOptions {
  headed: boolean;
  profile: string | null;
  /** How long the browser may take to start. */
  startupMs: number;
  /** Resolved page viewport for the session. */
  viewport?: Viewport;
  /** Optional abort signal to cancel startup and tear down spawned resources early. */
  signal?: AbortSignal;
}

/** A debugging port, or what gives a held browser's address: unexpanded, so no secret is on a command line. */
export type HarTarget = number | { def: LocalDef; port: number; id: string };

interface EngineCapabilities {
  /** Takes files of this machine for upload. */
  files: boolean;
  /** Saves downloads to this machine. */
  downloads: boolean;
  /** Supports --har CDP network recording. */
  har: boolean;
  /** Supports --explore (local Linux Chrome network routing and console/error collection). */
  explore: boolean;
  /** Can keep a run inside a service's allowed_domains. A run that has them is refused without it. */
  allowedDomains: boolean;
}

export interface Engine {
  /** The browser's name. */
  id: string;
  /** How output names it ("Lightpanda", "linux Chrome", "windows Chrome"). */
  label: string;
  capabilities: EngineCapabilities;
  /** Chrome on the Windows side of WSL, which cannot save to Linux paths. */
  windows?: true;
  /** Held by a daemon: it has no debugging port, so playbook recording cannot attach to it. */
  daemon?: true;
  /** The folder of its saved profiles. Absent: it has none. */
  profilesRoot?(): string;
  /** How the HAR recorder reaches the browser. Absent: by the state's debugging port. */
  harTarget?(state: State): HarTarget;
  start(options: StartOptions): Promise<State>;
  stop(state: State): Promise<void>;
  /**
   * Connects to an already started session browser of this engine. A local Chrome that cannot be connected to because
   * of tabs that never loaded closes them and calls onStuckTabsClosed.
   */
  attach(
    state: State,
    url: string | null,
    view?: ViewChoice | null,
    onStuckTabsClosed?: (count: number) => void,
    onPageClosed?: (info: PageClosedInfo) => void,
    sessionId?: string,
  ): Promise<Driver>;
}

/** Engines without a window have nothing to sign in in, and no saved profile: fail rather than drop the ask quietly. */
export function rejectWindowAndProfile(name: string, options: { headed: boolean; profile: string | null }): void {
  if (options.profile) throw new SessionError(`${name} has no saved profile. Use a session without \`profile\``);
  if (options.headed) throw new SessionError(`${name} has no window, so \`headed\` is not available`);
}
