/** Small readers the batch pieces share. */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { Json } from "./types.ts";

/** The entries of a folder; none when it is missing or is a file. */
export const list = (dir: string): string[] =>
  statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : [];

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
