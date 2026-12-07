/** The real implementations behind Deps: herdr, the host CLIs, WebArena and git. */

import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { startCloakBrowserContainer } from "../lib/cloakbrowser-container.ts";
import { resetShoppingAdminBookmarks } from "../webarena/commands.ts";
import { loadConfig } from "../webarena/config.ts";
import { listTasksPublic, resolveDatasetPath } from "../webarena/dataset.ts";
import { opencodeParentModel } from "./agents/opencode.ts";
import { detectCallerAgent } from "./detect.ts";
import { guardPanes } from "./guard.ts";
import { registryFile } from "./registry.ts";
import type { Deps } from "./types.ts";

let webarenaSitesCache: Map<number, string[]> | null = null;

function loadWebArenaTaskSites(id: number): string[] {
  if (!webarenaSitesCache) {
    const { config } = loadConfig(null);
    const { tasks } = listTasksPublic(resolveDatasetPath(config, null), config);
    webarenaSitesCache = new Map(tasks.map((task) => [task.task_id, task.sites]));
  }
  return webarenaSitesCache.get(id) ?? [];
}

export const defaults: Deps = {
  registry: registryFile,
  herdr: (args) => execFileSync("herdr", args, { encoding: "utf8" }),
  guardPanes,
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  now: Date.now,
  defaultAgent: () => detectCallerAgent(),
  parentModel: () => opencodeParentModel(),
  claudeDir: process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
  claudeVersion: () => execFileSync("claude", ["--version"], { encoding: "utf8" }).trim(),
  agyDir: process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), ".gemini", "antigravity-cli"),
  agyVersion: () => execFileSync("agy", ["--version"], { encoding: "utf8" }).trim(),
  opencodeDb: process.env.OPENCODE_DB || join(homedir(), ".local", "share", "opencode", "opencode.db"),
  opencodeVersion: () => execFileSync("opencode", ["--version"], { encoding: "utf8" }).trim(),
  piDir: process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"),
  piVersion: () => execFileSync("pi", ["--version"], { encoding: "utf8" }).trim(),
  webarenaIds: () => {
    const { config } = loadConfig(null);
    return listTasksPublic(resolveDatasetPath(config, null), config).tasks.map((task) => task.task_id);
  },
  webarenaTaskSites: (id) => loadWebArenaTaskSites(id),
  webarena: (args) => execFileSync("node", ["research/webarena.ts", ...args], { encoding: "utf8" }),
  resetWebArenaBookmarks: () => resetShoppingAdminBookmarks({ allowMissing: true }),
  resetWebArenaSite: (site) => {
    try {
      execFileSync("node", ["research/webarena.ts", "reset-site", "--site", site], {
        encoding: "utf8",
        stdio: "pipe",
      });
    } catch (error) {
      const stderr = (error as { stderr?: string | Buffer }).stderr;
      const stderrText = typeof stderr === "string" ? stderr : Buffer.isBuffer(stderr) ? stderr.toString("utf8") : "";
      const firstLine = stderrText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      const detail = firstLine || (error instanceof Error ? error.message : String(error));
      throw new Error(`resetWebArenaSite(${site}) failed: ${detail}`);
    }
  },
  startCloakBrowser: (options) => startCloakBrowserContainer(options),
  git: (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim(),
  out: (text) => process.stdout.write(`${text}\n`),
};
