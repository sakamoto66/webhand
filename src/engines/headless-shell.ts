/** chrome-headless-shell: Chrome without the browser UI, at about half the memory. No window and no saved profile. */

import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SessionError } from "../core/errors.ts";
import { attachLocal, commandOf, launchChrome, launchExtras } from "./chrome.ts";
import type { ChromeDef } from "./config.ts";
import { isFile, stopLocal, which } from "./process.ts";
import { type Engine, rejectWindowAndProfile } from "./types.ts";

/** WIZ_BROWSER_HEADLESS_SHELL, PATH, or the newest one in Playwright's browser cache. Tests replace this. */
export const shellProbe = {
  binary(): string | null {
    const given = process.env.WIZ_BROWSER_HEADLESS_SHELL;
    if (given && isFile(given)) return given;
    const onPath = which("chrome-headless-shell");
    if (onPath) return onPath;
    const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");
    let builds: string[] = [];
    try {
      builds = readdirSync(cache).filter((name) => name.startsWith("chromium_headless_shell-"));
    } catch {
      return null;
    }
    builds.sort((a, b) => Number.parseInt(b.split("-")[1], 10) - Number.parseInt(a.split("-")[1], 10));
    for (const build of builds) {
      const folder = join(cache, build);
      for (const inner of readdirSync(folder).filter((name) => name.startsWith("chrome-headless-shell"))) {
        const binary = join(folder, inner, "chrome-headless-shell");
        if (isFile(binary)) return binary;
      }
    }
    return null;
  },
};

function headless(id: string, def: ChromeDef | null): Engine {
  return {
    id,
    label: id === "headless-shell" ? "Chrome headless shell" : id,
    capabilities: { files: true, downloads: true, har: true, explore: true, allowedDomains: true },
    async start(options) {
      // No window to sign in in, and a profile made by Chrome may be newer than this build.
      rejectWindowAndProfile("The headless shell", options);
      const executable = commandOf(def) ?? shellProbe.binary();
      if (!executable) throw new SessionError("chrome-headless-shell was not found (set WIZ_BROWSER_HEADLESS_SHELL)");
      const state = await launchChrome(executable, { ...options, ...launchExtras(def), chrome: "linux", shell: true });
      return def ? { ...state, engine: id, browser: def } : state;
    },
    stop: stopLocal,
    attach: attachLocal,
  };
}

export const headlessShell = headless("headless-shell", null);
export const headlessShellFrom = headless;
