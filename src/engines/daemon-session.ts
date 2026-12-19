/** Starting and attaching to a session whose browser a daemon holds (see ipc/daemon.ts). */

import type { ViewChoice, Viewport } from "../browser/index.ts";
import type { Launch } from "../ipc/daemon.ts";
import { RemoteBrowser } from "../ipc/remote.ts";
import { resolveSidecarScript, startSidecar } from "../ipc/sidecar.ts";
import type { State } from "../storage/state.ts";

/** Starts the daemon and returns the state of the session it holds. */
export async function startDaemonSession(options: {
  engine: string;
  label: string;
  /** What the daemon runs or connects to (see ipc/daemon.ts). Unexpanded, so no secret is on its command line. */
  launch: Launch;
  viewport: Viewport;
  startupMs: number;
  signal?: AbortSignal;
}): Promise<State> {
  const { engine, viewport, startupMs } = options;
  const sidecar = await startSidecar({
    script: resolveSidecarScript(import.meta.url, "../ipc/daemon"),
    args: (socket) => [
      socket,
      engine,
      JSON.stringify(options.launch),
      String(viewport.width),
      String(viewport.height),
      String(startupMs),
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
    if (state.download_dir) await remote.allowDownloads(state.download_dir);
    if (url) await remote.goto(url);
  } catch (error) {
    await remote.close();
    throw error;
  }
  return remote;
}
