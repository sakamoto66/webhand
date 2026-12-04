/** The real implementations behind Deps: herdr, the host CLIs, WebArena and git. */

import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { startCloakBrowserContainer } from "../lib/cloakbrowser-container.ts";
import { resetShoppingAdminBookmarks } from "../webarena/commands.ts";
import { loadConfig } from "../webarena/config.ts";
import { listTasksPublic, resolveDatasetPath } from "../webarena/dataset.ts";
import { opencodeParentModel } from "./agents/opencode.ts";
import { detectCallerAgent } from "./detect.ts";
import type { Deps } from "./types.ts";

export const defaults: Deps = {
  herdr: (args) => execFileSync("herdr", args, { encoding: "utf8" }),
  herdrDetached: (args) => {
    // A failure to start is not reported: the batch is ending, and its terminal may be gone.
    spawn("herdr", args, { detached: true, stdio: "ignore" })
      .on("error", () => {})
      .unref();
  },
  onSignals: (handler) => {
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const signal of signals) process.on(signal, handler);
    return () => {
      for (const signal of signals) process.off(signal, handler);
    };
  },
  exit: (code) => process.exit(code),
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
