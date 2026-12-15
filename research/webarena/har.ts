/** Per-run HAR files for WebArena tasks: unique names while recording, canonical name for the external evaluator. */

import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { stamp } from "../../src/core/format.ts";

function stemAndExt(traceName: string): { stem: string; ext: string } {
  const ext = extname(traceName);
  return { stem: ext ? traceName.slice(0, -ext.length) : traceName, ext };
}

function uniqueStamp(date = new Date()): string {
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${stamp(date)}-${ms}`;
}

/** A fresh HAR path in the task folder, unique to this run so a late flush can never overwrite another run's file. */
export function uniqueHarPath(taskDir: string, traceName: string): string {
  const { stem, ext } = stemAndExt(traceName);
  return join(taskDir, `${stem}-${uniqueStamp()}-${randomBytes(3).toString("hex")}${ext}`);
}

/** Extracts a lexicographically comparable start timestamp key (YYYYMMDDHHMMSSmmm) from a per-run filename. */
function startStampKey(name: string, stem: string): string {
  const tail = name.slice(stem.length + 1);
  const match = /^(\d{8})[T-](\d{6})(?:-(\d{3}))?/.exec(tail);
  return match ? `${match[1]}${match[2]}${match[3] ?? "000"}` : "";
}

/** The newest HAR file in the task folder (per-run files win over the canonical fallback), or null. */
export function newestHarFile(taskDir: string, traceName: string, onlyFileName?: string): string | null {
  if (onlyFileName) {
    const only = join(taskDir, onlyFileName);
    return statSync(only, { throwIfNoEntry: false })?.isFile() ? only : null;
  }
  const { stem, ext } = stemAndExt(traceName);
  let names: string[];
  try {
    names = readdirSync(taskDir);
  } catch {
    return null;
  }
  let best: { path: string; startKey: string; mtimeMs: number } | null = null;
  for (const name of names) {
    if (name === traceName || !name.startsWith(`${stem}-`) || !name.endsWith(ext)) continue;
    if (/\.tmp-\d+(?:-[0-9a-f]+)?$/.test(name)) continue;
    const path = join(taskDir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    const startKey = startStampKey(name, stem);
    const mtimeMs = stat.mtimeMs;
    if (
      !best ||
      startKey > best.startKey ||
      (startKey === best.startKey &&
        (mtimeMs > best.mtimeMs || (mtimeMs === best.mtimeMs && name > basename(best.path))))
    ) {
      best = { path, startKey, mtimeMs };
    }
  }
  if (best) return best.path;
  const canonical = join(taskDir, traceName);
  return statSync(canonical, { throwIfNoEntry: false })?.isFile() ? canonical : null;
}

/**
 * Copies the run's HAR atomically (mode 0600) onto the canonical trace name the external evaluator expects.
 * `onlyFileName` pins the exact per-run file (from session meta); otherwise the newest per-run HAR wins.
 */
export function materializeHar(taskDir: string, traceName: string, onlyFileName?: string): string | null {
  const source = newestHarFile(taskDir, traceName, onlyFileName);
  if (!source) return null;
  const canonical = join(taskDir, traceName);
  if (source !== canonical) {
    const temp = `${canonical}.tmp-${process.pid}-${randomBytes(3).toString("hex")}`;
    try {
      copyFileSync(source, temp);
      chmodSync(temp, 0o600);
      renameSync(temp, canonical);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }
  return canonical;
}
