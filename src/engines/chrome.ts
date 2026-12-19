/**
 * The saved profiles of the built-in Chromes (the browsers themselves are definitions in assets/browsers.json). Two
 * kinds of profile:
 * - new: a temporary folder, deleted when the run ends. Nothing is signed in.
 * - profile:NAME: a saved wiz-browser profile. A person signs in once with `profile login`, and later
 *   runs reuse that sign-in. It is never the person's everyday Chrome profile.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SessionError } from "../core/errors.ts";
import { quote } from "../core/format.ts";
import * as workspace from "../core/workspace.ts";
import { windowsLocalAppData } from "./windows-host.ts";

export { browserUrl, checkWindowsChrome, probes } from "./windows-host.ts";

/** Chrome engines (--engine chrome / chrome:windows). */
export const CHROME_ENGINE_CHOICES = ["chrome", "chrome:windows"] as const;
export const PROFILE_NAME = /^[\p{L}\p{N}_-]+$/u;
function chromeProfilesRoot(chrome: string): string {
  if (chrome === "windows") return join(windowsLocalAppData(), "wiz-browser", "profiles");
  return join(workspace.stateHome(), "profiles");
}

export function profileDir(chrome: string, name: string): string {
  if (!PROFILE_NAME.test(name)) throw new SessionError(`Invalid profile name: ${quote(name)}`);
  return join(chromeProfilesRoot(chrome), name);
}

export function listProfiles(chrome: string): string[] {
  return profileNames(chromeProfilesRoot(chrome));
}

export function profileNames(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}
