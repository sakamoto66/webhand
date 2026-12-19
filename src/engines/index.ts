/**
 * The browsers a session can run on: the Chrome family built in here, and whatever browsers.json defines (see
 * config.ts). A definition replaces a built-in of the same name. session.ts starts and stops them through engineFor.
 */

import { SessionError } from "../core/errors.ts";
import type { State } from "../storage/state.ts";
import { chromeWindows, windowsChromeFrom } from "./chrome.ts";
import { type BrowserDef, builtinDefs, loadBrowsers } from "./config.ts";
import { shellProbe } from "./headless-shell.ts";
import { localEngine } from "./local.ts";
import { remoteEngine } from "./remote.ts";
import type { Engine } from "./types.ts";

const defs = builtinDefs();
const BUILTIN = new Map(
  [
    localEngine("chrome", defs.chrome, "linux Chrome"),
    chromeWindows,
    localEngine("headless-shell", defs["headless-shell"], "Chrome headless shell"),
  ].map((engine) => [engine.id, engine]),
);

/** Every name a session can be asked to run on. */
export function browserNames(): string[] {
  return ["auto", ...new Set([...BUILTIN.keys(), ...loadBrowsers().entries.keys()])];
}

function build(name: string, def: BrowserDef): Engine {
  if (def.type === "remote") return remoteEngine(name, def);
  return def.ref === "chrome:windows" ? windowsChromeFrom(name, def) : localEngine(name, def);
}

/** A session saved with allowed_domains is not attached by an engine that cannot enforce them. */
function guardAllowedDomains(engine: Engine): Engine {
  if (engine.capabilities.allowedDomains) return engine;
  return {
    ...engine,
    attach: async (state: State, ...rest) => {
      if (state.allowed_domains?.length) {
        throw new SessionError(
          `${engine.label} cannot enforce allowed_domains. Use browser chrome, chrome:windows or headless-shell`,
        );
      }
      return await engine.attach(state, ...rest);
    },
  };
}

/**
 * The engine of this name; no name is Chrome. `saved` is the definition a session was started with (its state's
 * `browser`), which wins over the files: a session stops as it started. null: it was started on a built-in.
 */
export function engineFor(id: string | undefined, saved?: BrowserDef | null): Engine {
  const name = id ?? "chrome";
  const def = saved === undefined ? loadBrowsers().entries.get(name)?.def : saved;
  const engine = def ? build(name, def) : BUILTIN.get(name);
  if (!engine) throw new SessionError(`Unknown browser ${name}. Available: ${browserNames().join(", ")}`);
  return guardAllowedDomains(engine);
}

/**
 * What auto means. A run that needs no window and no saved profile uses the headless shell when one is installed or
 * defined: half the memory, the same results. A window or a profile keeps Linux Chrome. A missing shell falls back to
 * Linux Chrome quietly: that is what the run used before. A named browser is taken as asked.
 */
export function chooseEngine(engine: string, options: { headed: boolean; profile: string | null }): string {
  if (engine !== "auto") return engine;
  if (options.headed || options.profile) return "chrome";
  return loadBrowsers().entries.has("headless-shell") || shellProbe.binary() ? "headless-shell" : "chrome";
}

/** Default Chrome engine for Chrome-only commands (profile, playbook record, doctor). */
export function defaultChromeEngine(): "chrome" | "chrome:windows" {
  return process.env.WIZ_BROWSER_ENGINE === "chrome:windows" ? "chrome:windows" : "chrome";
}
