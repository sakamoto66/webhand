/** Starting and attaching to a session whose browser a daemon holds (see ipc/daemon.ts). */

import type { ViewChoice, Viewport } from "../browser/index.ts";
import { RemoteBrowser } from "../ipc/remote.ts";
import { resolveSidecarScript, startSidecar } from "../ipc/sidecar.ts";
import type { State } from "../storage/state.ts";

/** Starts the daemon and returns the state of the session it holds. */
export async function startDaemonSession(options: {
  engine: string;
  label: string;
  /** What the daemon runs or connects to: [BINARY, PORT] or ["--endpoint", CDP_URL]. */
  target: string[];
  viewport: Viewport;
  startupMs: number;
  /** Also tells the daemon how long it may take to attach (an endpoint can be slow to answer). */
  passStartupMs?: boolean;
  start?: typeof startSidecar;
  signal?: AbortSignal;
}): Promise<State> {
  const { engine, viewport, startupMs } = options;
  const sidecar = await (options.start ?? startSidecar)({
    script: resolveSidecarScript(import.meta.url, "../ipc/daemon"),
    args: (socket) => [
      socket,
      engine,
      ...options.target,
      String(viewport.width),
      String(viewport.height),
      ...(options.passStartupMs ? [String(startupMs)] : []),
    ],
    tmpPrefix: "wiz-browser-",
    socketName: "rpc.sock",
    startupMs,
    failureMessage: `${options.label} did not start`,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return {
    pid: sidecar.pid,
    profile: sidecar.dir,
    saved_profile: null,
    chrome: "linux",
    engine,
    headed: false,
    viewport: { width: viewport.width, height: viewport.height },
    socket: sidecar.socket,
  };
}

export async function attachDaemon(state: State, url: string | null, view?: ViewChoice | null): Promise<RemoteBrowser> {
  const remote = await RemoteBrowser.connect(state.socket, view ?? null);
  try {
    if (state.allowed_domains?.length) await remote.guardDocuments(state.allowed_domains);
    if (url) await remote.goto(url);
  } catch (error) {
    await remote.close();
    throw error;
  }
  return remote;
}
