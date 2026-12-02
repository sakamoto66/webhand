/** Every engine --engine can name, one file each. session.ts starts and stops them through this table. */

import { browserRun } from "./browser-run.ts";
import { chrome, chromeWindows } from "./chrome.ts";
import { cloakbrowser } from "./cloakbrowser.ts";
import { docker } from "./docker.ts";
import { headlessShell, shellProbe } from "./headless-shell.ts";
import { kitesurf } from "./kitesurf.ts";
import { kitesurfDocker } from "./kitesurf-docker.ts";
import { lightpanda } from "./lightpanda.ts";
import { obscura } from "./obscura.ts";
import type { Engine } from "./types.ts";

const ENGINES: Engine[] = [
  chrome,
  chromeWindows,
  headlessShell,
  lightpanda,
  obscura,
  browserRun,
  kitesurf,
  cloakbrowser,
  kitesurfDocker,
  docker,
];
const BY_ID = new Map(ENGINES.map((engine) => [engine.id, engine]));

/** What runs the browser (--engine). auto is the default: see chooseEngine. */
export const ENGINE_CHOICES = ["auto", ...BY_ID.keys()];

/** The engine named in the session state; a state without one is Chrome. */
export function engineFor(id: string | undefined): Engine {
  const found = BY_ID.get(id ?? "chrome");
  if (!found) throw new Error(`Unknown engine ${id}`);
  return found;
}

/** How a session's browser reads in output: "Lightpanda", "linux Chrome", or "windows Chrome". */
export function hostName(id: string): string {
  return engineFor(id).label;
}

export { startCloakBrowserContainer } from "./cloakbrowser.ts";

/**
 * What auto means. A run that needs no window and no saved profile uses the headless shell when one is installed:
 * half the memory, the same results. A window or a profile keeps Linux Chrome. A missing shell falls back to
 * Linux Chrome quietly: that is what the run used before. A named engine is taken as asked.
 */
export function chooseEngine(engine: string, options: { headed: boolean; profile: string | null }): string {
  if (engine !== "auto") return engine;
  if (options.headed || options.profile) return "chrome";
  return shellProbe.binary() ? "headless-shell" : "chrome";
}

/** Default Chrome engine for Chrome-only commands (profile, record, doctor, catalog). */
export function defaultChromeEngine(): "chrome" | "chrome:windows" {
  return process.env.WEBHAND_ENGINE === "chrome:windows" ? "chrome:windows" : "chrome";
}
