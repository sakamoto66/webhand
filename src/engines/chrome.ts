/**
 * The local Chrome, which is also what the headless shell launches. Two kinds of profile:
 * - new: a temporary folder, deleted when the run ends. Nothing is signed in.
 * - profile:NAME: a saved webhand profile. A person signs in once with `profile login`, and later
 *   runs reuse that sign-in. It is never the person's everyday Chrome profile.
 *
 * On WSL, Chrome can be the Windows one. It is reachable only with mirrored networking, because
 * Chrome serves its debugging port on the Windows loopback.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { Browser, DEFAULT_VIEWPORT, type ViewChoice, type Viewport } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import { quote, sleep } from "../core/format.ts";
import * as workspace from "../core/workspace.ts";
import type { Driver } from "../ipc/remote.ts";
import type { State } from "../storage/session.ts";
import { childExited, children, exited, isFile, reachable, run, which } from "./process.ts";
import type { Engine, StartOptions } from "./types.ts";

/** Where Chrome runs (--chrome). */
export const CHROMES = ["auto", "linux", "windows"];
export const PROFILE_NAME = /^[\p{L}\p{N}_-]+$/u;
const WINDOWS_CHROME = [
  "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe",
  "/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe",
];

/** What the host looks like. Tests replace these. */
export const probes = {
  onWsl(): boolean {
    return Boolean(process.env.WSL_INTEROP) || existsSync("/proc/sys/fs/binfmt_misc/WSLInterop");
  },
  windowsChrome(): string | null {
    return WINDOWS_CHROME.find(isFile) ?? null;
  },
  networkingMode(): string | null {
    try {
      return run("wslinfo", ["--networking-mode"], { timeout: 5000 }) || null;
    } catch {
      return null;
    }
  },
  toWindows(path: string): string {
    return run("wslpath", ["-w", path]);
  },
};

function windowsLocalAppData(): string {
  let folder = "";
  try {
    folder = run("cmd.exe", ["/c", "echo %LOCALAPPDATA%"], { cwd: "/mnt/c", timeout: 10_000 });
  } catch {
    folder = "";
  }
  if (!folder || folder.includes("%")) throw new SessionError("Could not read %LOCALAPPDATA% from Windows");
  return run("wslpath", ["-u", folder]);
}

/** Returns the custom Chrome-family binary path from WEBHAND_CHROME_BIN, or null when unset/blank. */
export function customChromeBin(): string | null {
  return process.env.WEBHAND_CHROME_BIN?.trim() || null;
}

/** Splits WEBHAND_CHROME_ARGS into tokens without a shell, supporting quotes and backslash escapes outside '...'. */
export function parseChromeArgs(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let activeQuote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (activeQuote) {
      if (ch === activeQuote) {
        activeQuote = null;
      } else if (activeQuote === '"' && ch === "\\" && i + 1 < raw.length) {
        current += raw[++i];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      activeQuote = ch;
      inToken = true;
    } else if (ch === "\\" && i + 1 < raw.length) {
      current += raw[++i];
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
    } else {
      current += ch;
      inToken = true;
    }
  }
  if (activeQuote) throw new SessionError("WEBHAND_CHROME_ARGS has an unclosed quote");
  if (inToken) tokens.push(current);
  return tokens;
}

/** Returns ['linux' or 'windows', a note for the person when auto fell back]. */
export function chooseChrome(choice: string): [string, string | null] {
  if (!CHROMES.includes(choice)) throw new SessionError(`Unknown --chrome ${quote(choice)}`);
  if (choice === "linux") return ["linux", null];
  if (choice === "auto" && customChromeBin()) return ["linux", null];
  let reason: string | null = null;
  if (!probes.onWsl()) reason = "not running on WSL";
  else if (!probes.windowsChrome()) reason = "chrome.exe was not found on Windows";
  else if (probes.networkingMode() !== "mirrored") {
    reason =
      "WSL networking is not mirrored, so the Windows Chrome debugging port is unreachable. " +
      "Add networkingMode=mirrored under [wsl2] in %USERPROFILE%\\.wslconfig and run wsl --shutdown";
  }
  if (reason === null) return ["windows", null];
  if (choice === "windows") throw new SessionError(`Cannot use the Windows Chrome: ${reason}`);
  return ["linux", `Using the Linux Chrome: ${reason}`];
}

function profilesRoot(chrome: string): string {
  if (chrome === "windows") return join(windowsLocalAppData(), "webhand", "profiles");
  return join(workspace.stateHome(), "profiles");
}

export function profileDir(chrome: string, name: string): string {
  if (!PROFILE_NAME.test(name)) throw new SessionError(`Invalid profile name: ${quote(name)}`);
  return join(profilesRoot(chrome), name);
}

export function listProfiles(chrome: string): string[] {
  const root = profilesRoot(chrome);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** A local file under WSL must be addressed through \\wsl.localhost for the Windows Chrome. */
export function browserUrl(url: string, chrome: string): string {
  if (chrome !== "windows" || !url.startsWith("file:///")) return url;
  const rest = url.slice("file://".length);
  const at = rest.indexOf("?");
  const local = at < 0 ? rest : rest.slice(0, at);
  const query = at < 0 ? "" : rest.slice(at + 1);
  const unc = probes.toWindows(local).replaceAll("\\", "/"); // //wsl.localhost/Ubuntu/...
  return `file:${unc}${query ? `?${query}` : ""}`;
}

export function chromeArgs(
  executable: string,
  userDataDir: string,
  options: { headed: boolean; shell?: boolean; viewport?: Viewport; extraArgs?: string[] },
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
    ...(options.extraArgs ?? []),
    "about:blank",
  ];
  if (!options.headed && !options.shell) args.splice(1, 0, "--headless=new");
  return args;
}

/** Starts a Chrome-family binary (Chrome, or the headless shell) on a fresh or saved profile and waits for its debugging port. */
export async function launchChrome(executable: string, options: StartOptions & { shell?: boolean }): Promise<State> {
  const { headed, profile, chrome, shell } = options;
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const extraArgs = shell ? [] : parseChromeArgs(process.env.WEBHAND_CHROME_ARGS);
  let folder: string;
  if (profile) {
    folder = profileDir(chrome, profile);
    mkdirSync(folder, { recursive: true });
    rmSync(join(folder, "DevToolsActivePort"), { force: true });
  } else if (chrome === "windows") {
    const temporary = join(windowsLocalAppData(), "webhand", "tmp");
    mkdirSync(temporary, { recursive: true });
    folder = mkdtempSync(join(temporary, "webhand-"));
  } else {
    folder = mkdtempSync(join(tmpdir(), "webhand-"));
  }
  const userDataDir = chrome === "windows" ? probes.toWindows(folder) : folder;
  const [command, ...args] = chromeArgs(executable, userDataDir, { headed, shell, viewport, extraArgs });
  const child = spawn(command, args, {
    detached: true, // its own process group, so it outlives this CLI call and stops as a group
    stdio: "ignore",
    cwd: chrome === "windows" ? "/mnt/c" : undefined,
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
    ...(shell ? { engine: "headless-shell" } : {}),
  };
  const portFile = join(folder, "DevToolsActivePort");
  const deadline = performance.now() + options.startupMs;
  while (performance.now() < deadline) {
    if (childExited(pid) && chrome === "linux") break;
    const text = isFile(portFile) ? readFileSync(portFile, "utf8") : "";
    if (text.trim()) {
      state.port = Number.parseInt(text.split(/\s/)[0], 10);
      if (chrome === "linux" || (await reachable(state.port))) return state;
    }
    await sleep(50);
  }
  await stopLocal(state);
  if (profile && childExited(pid)) {
    throw new SessionError(`Chrome exited at once. Is profile ${quote(profile)} open in another Chrome window?`);
  }
  throw new SessionError("Chrome did not open a reachable debugging port");
}

/** The only way to close the Windows Chrome: the WSL pid is just the interop proxy. */
async function closeOverCdp(port: number): Promise<boolean> {
  try {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 });
    try {
      const cdp = await browser.newBrowserCDPSession();
      await cdp.send("Browser.close").catch(() => {});
    } finally {
      await browser.close().catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

/** Ends a browser process of this machine (Chrome, the headless shell, or an engine's daemon) and its temporary folder. */
export async function stopLocal(state: State): Promise<void> {
  // A saved profile closes over CDP too, so Chrome writes its cookies before it exits.
  if ((state.chrome === "windows" || state.saved_profile) && state.port) {
    if (await closeOverCdp(state.port)) await exited(state.pid, 10_000); // Let Chrome finish writing first.
  }
  try {
    process.kill(-state.pid, "SIGTERM");
  } catch {
    // Already gone.
  }
  if (!(await exited(state.pid, state.chrome === "windows" ? 5000 : 2000))) {
    // A browser slow to exit (a loaded machine) is still writing into its folder: end it, or the folder cannot go.
    try {
      process.kill(-state.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    await exited(state.pid, 2000);
  }
  if (!state.saved_profile) {
    // A temporary folder is only tidying: it may not fail the call, which has done what it was asked to
    // (round of full test runs at once: ENOTEMPTY turned "the browser did not start" into a crash).
    try {
      rmSync(state.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Left behind in the temporary folder.
    }
  }
}

/** Connects to a local Chrome or headless-shell instance over its debugging port. */
export async function attachLocal(
  state: State,
  url: string | null,
  view?: ViewChoice | null,
  onStuckTabsClosed?: (count: number) => void,
): Promise<Driver> {
  return await Browser.open(url, {
    port: state.port,
    onStuckTabsClosed,
    view,
    downloadDir: state.download_dir ?? null,
    explore: state.explore ?? null,
    allowedDomains: state.allowed_domains ?? null,
    viewport: state.headed ? null : (state.viewport ?? null),
  });
}

export const chrome: Engine = {
  id: "chrome",
  label: null,
  capabilities: { localFiles: true, har: true, explore: true, allowedDomains: true },
  async start(options) {
    let executable: string | null;
    if (options.chrome === "windows") {
      executable = probes.windowsChrome();
      if (!executable) throw new SessionError("chrome.exe was not found on Windows");
    } else {
      const custom = customChromeBin();
      if (custom) {
        if (!isFile(custom)) throw new SessionError(`WEBHAND_CHROME_BIN was not found: ${quote(custom)}`);
        executable = custom;
      } else {
        executable = which("google-chrome");
        if (!executable) throw new SessionError("google-chrome was not found");
      }
    }
    return launchChrome(executable, options);
  },
  stop: stopLocal,
  attach: attachLocal,
};
