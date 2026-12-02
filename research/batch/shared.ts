/** Pieces every agent adapter builds a run from. */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Job, Json, Options, TaskSource } from "./types.ts";

export const AUTO_ANSWER = join(import.meta.dirname, "..", "auto-answer.ts");

/** The run's environment: what every host gets, then what its task source adds. */
export function runEnv(job: Job, home: string, options: Options, task: TaskSource): Record<string, string> {
  const env: Record<string, string> = { WEBHAND_HOME: home };
  // A new pane does not get the caller's environment, so what the caller set is named here.
  for (const name of [
    "WEBHAND_SCREENSHOTS",
    "WEBHAND_ENGINE",
    "WEBHAND_OBSCURA",
    "WEBHAND_OBSCURA_ALLOW_PRIVATE",
    "WEBHAND_CLOAKBROWSER_URL",
    "WEBHAND_CLOAKBROWSER_IMAGE",
    "WEBHAND_CLOAKBROWSER_ARGS",
    "WEBHAND_CLOAKBROWSER_SEAT_WAIT_MS",
    "WEBHAND_STARTUP_MS",
  ]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return { ...env, ...task.env(job, options) };
}

/** The entries of a folder; none when it is missing or is a file. */
export const list = (dir: string): string[] =>
  statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : [];
export const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export function jsonLines(file: string): Json[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return []; // A line still being written.
      }
    });
}
