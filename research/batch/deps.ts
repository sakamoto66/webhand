/** The real implementations behind Deps: acpx, WebArena and git. */

import { execFileSync, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { startCloakBrowserContainer } from "../lib/cloakbrowser-container.ts";
import { manualRoots, newKept, screen } from "../progress/dashboard.ts";
import { resetShoppingAdminBookmarks } from "../webarena/commands.ts";
import { loadConfig } from "../webarena/config.ts";
import { listTasksPublic, resolveDatasetPath } from "../webarena/dataset.ts";
import { ACPX_VERSION, makeRunDir, redactLine } from "./acpx.ts";
import { detectCallerAgent, opencodeParentModel } from "./detect.ts";
import { registryFile } from "./registry.ts";
import type { AcpxExit, Deps } from "./types.ts";

let webarenaSitesCache: Map<number, string[]> | null = null;

function loadWebArenaTaskSites(id: number): string[] {
  if (!webarenaSitesCache) {
    const { config } = loadConfig(null);
    const { tasks } = listTasksPublic(resolveDatasetPath(config, null), config);
    webarenaSitesCache = new Map(tasks.map((task) => [task.task_id, task.sites]));
  }
  return webarenaSitesCache.get(id) ?? [];
}

/** Splits a stream into lines, passing each through `keep` and writing what it returns. */
function redactedWriter(file: string): { write(chunk: Buffer | string): void; end(): void } {
  const stream = createWriteStream(file, { flags: "a", mode: 0o600 });
  let rest = "";
  const emit = (line: string) => {
    const kept = redactLine(line);
    if (kept !== null) stream.write(`${kept}\n`);
  };
  return {
    write(chunk) {
      const lines = (rest + chunk.toString()).split("\n");
      rest = lines.pop() ?? "";
      lines.forEach(emit);
    },
    end() {
      if (rest) emit(rest);
      stream.end();
    },
  };
}

/** `acpx exec` through npx at the pinned version; its output goes to `log` with account names removed. */
function runAcpx(args: string[], run: { cwd: string; env: Record<string, string>; log: string; limitMs: number }) {
  return new Promise<AcpxExit>((done) => {
    const out = redactedWriter(run.log);
    const err = redactedWriter(`${run.log}.stderr`);
    const child = spawn("npx", ["-y", `acpx@${ACPX_VERSION}`, ...args], {
      cwd: run.cwd,
      env: run.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
    }, run.limitMs);
    child.stdout.on("data", (chunk) => out.write(chunk));
    child.stderr.on("data", (chunk) => err.write(chunk));
    const finish = (code: number | null, error?: string) => {
      clearTimeout(timer);
      out.end();
      err.end();
      done({ code, killed, ...(error ? { error } : {}) });
    };
    child.on("error", (error) => finish(null, error.message));
    child.on("close", (code) => finish(code));
  });
}

const trimmed = (command: string, args: string[]) => {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};

export const defaults: Deps = {
  registry: registryFile,
  acpx: runAcpx,
  runDir: (settings) => makeRunDir(process.cwd(), settings),
  acpxVersion: () => {
    const found = execFileSync("npx", ["-y", `acpx@${ACPX_VERSION}`, "--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (found !== ACPX_VERSION) throw new Error(`acpx ${found} ran, not the pinned ${ACPX_VERSION}`);
    return found;
  },
  which: (command) => trimmed("which", [command]),
  hostVersion: (command) => trimmed(command, ["--version"]),
  progress: () => screen(newKept(registryFile(), manualRoots(), 5 * 60_000), Date.now()),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  now: Date.now,
  defaultAgent: () => detectCallerAgent(),
  parentModel: () => opencodeParentModel(),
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
