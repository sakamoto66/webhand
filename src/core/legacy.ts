/**
 * The old name of this tool was "webhand". Anything it left behind keeps working for a while:
 * WEBHAND_* environment variables, the ~/.webhand folder, and a project's .webhand/ folder.
 */

import { renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDir } from "./fs.ts";

export const LEGACY_FOLDER = ".webhand";
const LEGACY_ENV = "WEBHAND_";
const ENV = "WIZ_BROWSER_";

/**
 * Copies each WEBHAND_X that has no WIZ_BROWSER_X into WIZ_BROWSER_X, so the rest of the code reads only the new names.
 * The new name wins when both are set. Returns the old names it used; never their values.
 */
export function adoptLegacyEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const adopted: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(LEGACY_ENV) || value === undefined) continue;
    const next = ENV + key.slice(LEGACY_ENV.length);
    if (env[next] !== undefined) continue;
    env[next] = value;
    adopted.push(key);
  }
  return adopted;
}

/**
 * The user's folder when no WIZ_BROWSER_HOME is set. A ~/.webhand from before the rename is moved to `next` once;
 * the move is a single rename, so a failure leaves the old folder untouched and it keeps being used.
 */
export function adoptLegacyHome(next: string): string {
  const legacy = join(homedir(), LEGACY_FOLDER);
  if (isDir(next) || !isDir(legacy)) return next;
  try {
    renameSync(legacy, next);
    process.stderr.write(`wiz-browser: moved ${legacy} to ${next} (the old name was webhand)\n`);
    return next;
  } catch {
    // Another process may have moved it first.
    return isDir(next) ? next : legacy;
  }
}
