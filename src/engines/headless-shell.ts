/** chrome-headless-shell: Chrome without the browser UI, at about half the memory. No window and no saved profile. */

import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isFile, which } from "./process.ts";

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
