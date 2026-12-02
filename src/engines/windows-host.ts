/** The Windows side of a WSL host: whether its Chrome is usable, and how its paths and files are addressed. */

import { existsSync } from "node:fs";
import { SessionError } from "../core/errors.ts";
import { isFile, run } from "./process.ts";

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

export function windowsLocalAppData(): string {
  let folder = "";
  try {
    folder = run("cmd.exe", ["/c", "echo %LOCALAPPDATA%"], { cwd: "/mnt/c", timeout: 10_000 });
  } catch {
    folder = "";
  }
  if (!folder || folder.includes("%")) throw new SessionError("Could not read %LOCALAPPDATA% from Windows");
  return run("wslpath", ["-u", folder]);
}

/** Returns null if Windows Chrome on WSL is usable, or the reason why it is not. */
export function checkWindowsChrome(): string | null {
  if (!probes.onWsl()) return "not running on WSL";
  if (!probes.windowsChrome()) return "chrome.exe was not found on Windows";
  if (probes.networkingMode() !== "mirrored") {
    return (
      "WSL networking is not mirrored, so the Windows Chrome debugging port is unreachable. " +
      "Add networkingMode=mirrored under [wsl2] in %USERPROFILE%\\.wslconfig and run wsl --shutdown"
    );
  }
  return null;
}

/** Resolves the Chrome host ('linux' or 'windows') for a Chrome engine ID, verifying Windows Chrome prerequisites. */
export function resolveChromeHost(engine: string): "linux" | "windows" {
  if (engine === "chrome:windows") {
    const reason = checkWindowsChrome();
    if (reason !== null) throw new SessionError(`Cannot use the Windows Chrome: ${reason}`);
    return "windows";
  }
  return "linux";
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
