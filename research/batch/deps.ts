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
  webarena: (args) => execFileSync("node", ["research/webarena.ts", ...args], { encoding: "utf8" }),
  resetWebArenaBookmarks: () => resetShoppingAdminBookmarks({ allowMissing: true }),
  startCloakBrowser: (options) => startCloakBrowserContainer(options),
  git: (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim(),
  out: (text) => process.stdout.write(`${text}\n`),
};
