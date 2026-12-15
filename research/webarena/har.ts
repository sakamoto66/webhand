/** Per-run HAR files for WebArena tasks: unique names while recording, canonical name for the external evaluator. */

import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { stamp } from "../../src/core/format.ts";

function stemAndExt(traceName: string): { stem: string; ext: string } {
  return traceName.endsWith(".har")
    ? { stem: traceName.slice(0, -".har".length), ext: ".har" }
    : { stem: traceName, ext: "" };
}

/** A fresh HAR path in the task folder, unique to this run so a late flush can never overwrite another run's file. */
export function uniqueHarPath(taskDir: string, traceName: string): string {
  const { stem, ext } = stemAndExt(traceName);
  return join(taskDir, `${stem}-${stamp()}-${randomBytes(3).toString("hex")}${ext}`);
}

/** The newest HAR file in the task folder (the canonical name counts as a candidate), or null. */
export function newestHarFile(taskDir: string, traceName: string, onlyFileName?: string): string | null {
  if (onlyFileName) {
    const only = join(taskDir, onlyFileName);
    return existsSync(only) ? only : null;
  }
  const { stem, ext } = stemAndExt(traceName);
  let names: string[];
  try {
    names = readdirSync(taskDir);
  } catch {
    return null;
  }
  let best: { path: string; mtimeMs: number } | null = null;
  for (const name of names) {
    if (name !== traceName && !(name.startsWith(`${stem}-`) && name.endsWith(ext))) continue;
    const path = join(taskDir, name);
    const mtimeMs = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (!best || mtimeMs > best.mtimeMs || (mtimeMs === best.mtimeMs && name > basename(best.path))) {
      best = { path, mtimeMs };
    }
  }
  return best?.path ?? null;
}

/**
 * Copies the run's HAR onto the canonical trace name the external evaluator expects, and returns that path.
 * `onlyFileName` pins the exact per-run file (from session meta); otherwise the newest HAR in the folder wins.
 */
export function materializeHar(taskDir: string, traceName: string, onlyFileName?: string): string | null {
  const source = newestHarFile(taskDir, traceName, onlyFileName);
  if (!source) return null;
  const canonical = join(taskDir, traceName);
  if (source !== canonical) copyFileSync(source, canonical);
  return canonical;
}
