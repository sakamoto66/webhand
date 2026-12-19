/**
 * The local Chrome, which is also what the headless shell launches. Two kinds of profile:
 * - new: a temporary folder, deleted when the run ends. Nothing is signed in.
 * - profile:NAME: a saved wiz-browser profile. A person signs in once with `profile login`, and later
 *   runs reuse that sign-in. It is never the person's everyday Chrome profile.
 *
 * On WSL, Chrome can be the Windows one. It is reachable only with mirrored networking, because
 * Chrome serves its debugging port on the Windows loopback (see windows-host.ts).
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Driver } from "../browser/driver.ts";
import { Browser, DEFAULT_VIEWPORT, type PageClosedInfo, type ViewChoice, type Viewport } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import { quote, sleepAbortable } from "../core/format.ts";
import * as workspace from "../core/workspace.ts";
import type { State } from "../storage/state.ts";
import { browserEnv, type ChromeDef, expand } from "./config.ts";
import { childExited, children, isFile, reachable, stopLocal, which } from "./process.ts";
import type { Engine, StartOptions } from "./types.ts";
import { probes, resolveChromeHost, windowsLocalAppData } from "./windows-host.ts";

export { browserUrl, checkWindowsChrome, probes, resolveChromeHost } from "./windows-host.ts";

/** Chrome engines (--engine chrome / chrome:windows). */
export const CHROME_ENGINE_CHOICES = ["chrome", "chrome:windows"] as const;
export const PROFILE_NAME = /^[\p{L}\p{N}_-]+$/u;
function chromeProfilesRoot(chrome: string): string {
  if (chrome === "windows") return join(windowsLocalAppData(), "wiz-browser", "profiles");
  return join(workspace.stateHome(), "profiles");
}

export function profileDir(chrome: string, name: string): string {
  if (!PROFILE_NAME.test(name)) throw new SessionError(`Invalid profile name: ${quote(name)}`);
  return join(chromeProfilesRoot(chrome), name);
}

export function listProfiles(chrome: string): string[] {
  return profileNames(chromeProfilesRoot(chrome));
}

export function profileNames(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function chromeArgs(
  executable: string,
  userDataDir: string,
  options: { headed: boolean; shell?: boolean; viewport?: Viewport },
): string[] {
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const args = [
    executable,
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-crash-restore-bubble",
    // Chrome's window includes 87px of browser UI, so W x (H + 87) shows a W x H page. The headless shell has no UI:
    // its window is the page, so it takes the page size. The same viewport, or the two read different elements.
    options.shell
      ? `--window-size=${viewport.width},${viewport.height}`
      : `--window-size=${viewport.width},${viewport.height + 87}`,
    "about:blank",
  ];
  if (!options.headed && !options.shell) args.splice(1, 0, "--headless=new");
  return args;
}

/** Starts a Chrome-family binary (Chrome, or the headless shell) on a fresh or saved profile and waits for its debugging port. */
export async function launchChrome(
  executable: string,
  options: StartOptions & { chrome: "linux" | "windows"; shell?: boolean; args?: string[]; env?: NodeJS.ProcessEnv },
): Promise<State> {
  if (options.signal?.aborted) throw new SessionError("Chrome startup aborted");
  const { headed, profile, chrome, shell } = options;
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  let folder: string;
  if (profile) {
    folder = profileDir(chrome, profile);
    mkdirSync(folder, { recursive: true });
    rmSync(join(folder, "DevToolsActivePort"), { force: true });
  } else if (chrome === "windows") {
    const temporary = join(windowsLocalAppData(), "wiz-browser", "tmp");
    mkdirSync(temporary, { recursive: true });
    folder = mkdtempSync(join(temporary, "wiz-browser-"));
  } else {
    folder = mkdtempSync(join(tmpdir(), "wiz-browser-"));
  }
  const userDataDir = chrome === "windows" ? probes.toWindows(folder) : folder;
  const [command, ...args] = chromeArgs(executable, userDataDir, { headed, shell, viewport });
  args.splice(-1, 0, ...(options.args ?? [])); // Before the about:blank that ends the list.
  const child = spawn(command, args, {
    detached: true, // its own process group, so it outlives this CLI call and stops as a group
    stdio: "ignore",
    cwd: chrome === "windows" ? "/mnt/c" : undefined,
    env: options.env,
  });
  child.on("error", () => {});
  child.unref();
  const pid = child.pid as number;
  children.set(pid, child);
  const state: State = {
    pid,
    profile: folder,
    saved_profile: profile,
    chrome,
    headed,
    viewport: { width: viewport.width, height: viewport.height },
    ...(shell ? { engine: "headless-shell" } : chrome === "windows" ? { engine: "chrome:windows" } : {}),
  };
  const portFile = join(folder, "DevToolsActivePort");
  const deadline = performance.now() + options.startupMs;
  while (performance.now() < deadline && !options.signal?.aborted) {
    if (childExited(pid) && chrome === "linux") break;
    const text = isFile(portFile) ? readFileSync(portFile, "utf8") : "";
    if (text.trim()) {
      state.port = Number.parseInt(text.split(/\s/)[0], 10);
      if (chrome === "linux" || (await reachable(state.port))) {
        if (options.signal?.aborted) break;
        return state;
      }
    }
    await sleepAbortable(50, options.signal);
  }
  await stopLocal(state);
  if (options.signal?.aborted) throw new SessionError("Chrome startup aborted");
  if (profile && childExited(pid)) {
    throw new SessionError(`Chrome exited at once. Is profile ${quote(profile)} open in another Chrome window?`);
  }
  throw new SessionError("Chrome did not open a reachable debugging port");
}

/** Connects to a local Chrome or headless-shell instance over its debugging port. */
export async function attachLocal(
  state: State,
  url: string | null,
  view?: ViewChoice | null,
  onStuckTabsClosed?: (count: number) => void,
  onPageClosed?: (info: PageClosedInfo) => void,
  sessionId?: string,
  rememberTab?: boolean,
): Promise<Driver> {
  return await Browser.open(url, {
    port: state.port,
    onStuckTabsClosed,
    onPageClosed,
    sessionId,
    rememberTab,
    view,
    downloadDir: state.download_dir ?? null,
    har: state.har?.path ?? null,
    explore: state.explore ?? null,
    allowedDomains: state.allowed_domains ?? null,
    viewport: state.headed ? null : (state.viewport ?? null),
  });
}

/** An executable a definition names: a path, or a command on PATH. */
function executableOf(command: string): string {
  const found = isFile(command) ? command : which(command);
  if (!found) throw new SessionError(`${command} was not found`);
  return found;
}

/** The definition's own executable, `${VAR}` filled in. null: it names none. */
export function commandOf(def: ChromeDef | null): string | null {
  return def?.command ? executableOf(expand(def.command, browserEnv(def))) : null;
}

/** What a definition adds to a Chrome launch. */
export function launchExtras(def: ChromeDef | null) {
  if (!def) return {};
  const env = browserEnv(def);
  return { args: (def.args ?? []).map((arg) => expand(arg, env)), env };
}

function linuxChrome(id: string, def: ChromeDef | null): Engine {
  return {
    id,
    label: id === "chrome" ? "linux Chrome" : id,
    profilesRoot: () => chromeProfilesRoot("linux"),
    capabilities: { files: true, downloads: true, explore: true, allowedDomains: true },
    async start(options) {
      const executable = commandOf(def) ?? which("google-chrome");
      if (!executable) throw new SessionError("google-chrome was not found");
      const state = await launchChrome(executable, { ...options, ...launchExtras(def), chrome: "linux" });
      return def ? { ...state, engine: id, browser: def } : state;
    },
    stop: stopLocal,
    attach: attachLocal,
  };
}

function windowsChrome(id: string, def: ChromeDef | null): Engine {
  return {
    id,
    label: id === "chrome:windows" ? "windows Chrome" : id,
    windows: true,
    profilesRoot: () => chromeProfilesRoot(resolveChromeHost("chrome:windows")),
    capabilities: { files: true, downloads: false, explore: false, allowedDomains: true },
    async start(options) {
      resolveChromeHost("chrome:windows");
      const executable = commandOf(def) ?? probes.windowsChrome();
      if (!executable) throw new SessionError("chrome.exe was not found on Windows");
      const state = await launchChrome(executable, { ...options, ...launchExtras(def), chrome: "windows" });
      return def ? { ...state, engine: id, browser: def } : state;
    },
    stop: stopLocal,
    attach: attachLocal,
  };
}

export const chrome = linuxChrome("chrome", null);
export const chromeWindows = windowsChrome("chrome:windows", null);

/** A definition with `ref` "chrome" or "chrome:windows". */
export function chromeFrom(name: string, def: ChromeDef): Engine {
  return def.ref === "chrome:windows" ? windowsChrome(name, def) : linuxChrome(name, def);
}
