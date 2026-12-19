/**
 * A browser a command serves over CDP (a binary such as Lightpanda, or `docker run`). The command runs on its own
 * until the session stops; the MCP server holds the connection, because some of these drop their pages when a CDP
 * connection ends. It has a window or a saved profile only when its definition says how to ask for them.
 */

import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { DEFAULT_VIEWPORT, type Viewport } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import { quote } from "../core/format.ts";
import { stateHome } from "../core/workspace.ts";
import type { State } from "../storage/state.ts";
import { type Address, attachServed, untilServing } from "./attach.ts";
import { PROFILE_NAME } from "./chrome.ts";
import { browserEnv, expand, type LocalDef } from "./config.ts";
import { shellProbe } from "./headless-shell.ts";
import { childExited, children, exited, freePort, isFile, terminateProcessGroup, which } from "./process.ts";
import { type Engine, rejectWindowAndProfile, type StartOptions } from "./types.ts";

/** What one session's command is given: its port, a name of its own, and what the browser is to show. */
interface Instance {
  port: number;
  id: string;
}

/** What the run asked for: a saved profile's folder, a window and a page size; and where its data goes. */
export interface Asked {
  folder?: string;
  headed?: boolean;
  viewport?: Viewport;
  /** {data_dir}: the saved profile's folder, or a temporary one. */
  dataDir?: string;
}

/**
 * `${VAR}` and then {port}, {id}, {cwd} (where uploads come from, which a container has to mount), {data_dir},
 * {width}, {height} and {height+N} (a window with N pixels of browser UI).
 */
function fill(value: string, env: NodeJS.ProcessEnv, instance: Instance, asked: Asked): string {
  const { width, height } = asked.viewport ?? DEFAULT_VIEWPORT;
  return expand(value, env)
    .replaceAll("{port}", String(instance.port))
    .replaceAll("{id}", instance.id)
    .replaceAll("{cwd}", process.cwd())
    .replaceAll("{data_dir}", asked.dataDir ?? "")
    .replaceAll("{width}", String(width))
    .replace(/\{height(?:\+(\d+))?\}/g, (_match, added: string | undefined) => String(height + Number(added ?? 0)));
}

/** `args` with the profile and window arguments where `{profile_args}` and `{headed_args}` stand, else at the end. */
function withAsked(def: LocalDef, asked: Asked): string[] {
  const folder = asked.folder;
  const extra = new Map([
    ["{profile_args}", folder ? (def.profile?.args ?? []).map((arg) => arg.replaceAll("{profile}", folder)) : []],
    ["{headed_args}", asked.headed ? (def.headed?.args ?? []) : (def.headless?.args ?? [])],
  ]);
  const args = def.args ?? [];
  const placed = args.flatMap((arg) => extra.get(arg) ?? [arg]);
  const rest = [...extra].flatMap(([marker, added]) => (args.includes(marker) ? [] : added));
  return [...placed, ...rest];
}

export function localCommand(def: LocalDef, instance: Instance, asked: Asked = {}) {
  const env = browserEnv(def);
  const filled = (value: string) => fill(value, env, instance, asked);
  return {
    env,
    command: filled(def.command),
    args: withAsked(def, asked).map(filled),
    /** null: the Chrome-style debugging port. */
    url: def.url ? filled(def.url) : null,
    stop: def.stop ? { command: filled(def.stop.command), args: (def.stop.args ?? []).map(filled) } : null,
  };
}

/** Saved profiles of one browser: the built-in Chrome's folder, or one of the browser's own. */
function profilesRoot(name: string, def: LocalDef): string {
  return join(stateHome(), ...(def.profile?.folder ? [def.profile.folder] : ["browser-profiles", name]));
}

function profileFolder(name: string, def: LocalDef, profile: string): string {
  if (!PROFILE_NAME.test(profile)) throw new SessionError(`Invalid profile name: ${quote(profile)}`);
  const folder = join(profilesRoot(name, def), profile);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return folder;
}

/** The command's executable. {headless-shell} stands for the one found on this machine. */
function executable(command: string, env: NodeJS.ProcessEnv): string {
  if (command === "{headless-shell}") {
    const found = shellProbe.binary();
    if (!found) throw new SessionError("chrome-headless-shell was not found (set WIZ_BROWSER_HEADLESS_SHELL)");
    return found;
  }
  const filled = expand(command, env);
  if (!isFile(filled) && !which(filled)) throw new SessionError(`${filled} was not found on PATH`);
  return filled;
}

/** A session saved without its instance (by an earlier version) has only the port. */
function instanceOf(state: State): Instance {
  return state.instance ?? { port: state.port, id: "" };
}

/** Where the session's browser answers: the definition's `url`, or the Chrome-style debugging port. */
function addressOf(def: LocalDef, instance: Instance): Address {
  return { url: localCommand(def, instance).url ?? `http://127.0.0.1:${instance.port}`, headers: {} };
}

/** Lets the browser write its profile out before it is killed. A browser that is gone already is not an error. */
async function closeBrowser(address: Address, pid: number): Promise<void> {
  try {
    const browser = await chromium.connectOverCDP(address.url, { timeout: 5000 });
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send("Browser.close").catch(() => {});
    await browser.close().catch(() => {});
    await exited(pid, 10_000); // Let it finish writing first.
  } catch {
    // The window was closed by a person, or the browser is gone.
  }
}

/** Failing to stop is not an error: the thing may be gone already. */
async function runStop(def: LocalDef, instance: Instance): Promise<void> {
  if (!def.stop) return;
  try {
    const { stop, env } = localCommand(def, instance);
    if (!stop) return;
    await new Promise<void>((resolve) => {
      execFile(stop.command, stop.args, { env, timeout: 30_000 }, () => resolve());
    });
  } catch {
    // A variable it needs is not set here.
  }
}

/** A temporary folder is only tidying: it may not fail a call that has done what it was asked to. */
function removeFolder(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Left behind in the temporary folder.
  }
}

/** `label` is given for a built-in, whose definition is the package's and is not kept in the session state. */
export function localEngine(name: string, def: LocalDef, label?: string): Engine {
  return {
    id: name,
    label: label ?? name,
    ...(def.profile ? { profilesRoot: () => profilesRoot(name, def) } : {}),
    capabilities: {
      // Whether this browser can really do these is what `doctor --browser` tries.
      files: true,
      downloads: true,
      allowedDomains: def.allowed_domains ?? false,
    },
    async start(options: StartOptions): Promise<State> {
      rejectWindowAndProfile(label ?? name, {
        headed: options.headed && !def.headed,
        profile: def.profile ? null : options.profile,
      });
      if (options.signal?.aborted) throw new SessionError(`${label ?? name} startup aborted`);
      const instance: Instance = { port: await freePort(), id: randomBytes(4).toString("hex") };
      const viewport = options.viewport ?? DEFAULT_VIEWPORT;
      const saved = options.profile ? profileFolder(name, def, options.profile) : null;
      const temporary = !saved && def.args?.some((arg) => arg.includes("{data_dir}"));
      const dataDir = saved ?? (temporary ? mkdtempSync(join(tmpdir(), "wiz-browser-")) : "");
      const asked: Asked = {
        ...(saved ? { folder: saved } : {}),
        ...(options.headed ? { headed: true } : {}),
        viewport,
        dataDir,
      };
      const discard = () => {
        if (temporary) removeFolder(dataDir);
      };
      let pid: number;
      try {
        const { args, env } = localCommand(def, instance, asked);
        const child = spawn(executable(def.command, env), args, { detached: true, stdio: "ignore", env });
        child.on("error", () => {});
        child.unref();
        pid = child.pid as number;
        children.set(pid, child);
      } catch (error) {
        discard();
        throw error;
      }
      try {
        await untilServing(label ?? name, addressOf(def, instance), {
          startupMs: Math.max(options.startupMs, def.startup_ms ?? 0),
          signal: options.signal,
          dead: () => childExited(pid) === true,
        });
      } catch (error) {
        const exitedAtOnce = childExited(pid) === true;
        await terminateProcessGroup(pid);
        await runStop(def, instance);
        discard();
        if (options.profile && exitedAtOnce) {
          throw new SessionError(
            `${label ?? name} exited at once. Is profile ${quote(options.profile)} open in another window?`,
          );
        }
        throw error;
      }
      return {
        pid,
        port: instance.port,
        profile: dataDir,
        saved_profile: options.profile,
        chrome: "linux",
        ...(label && name === "chrome" ? {} : { engine: name }),
        headed: options.headed,
        viewport: { width: viewport.width, height: viewport.height },
        ...(label ? {} : { browser: def }),
        instance,
      };
    },
    async stop(state: State): Promise<void> {
      if (state.saved_profile) await closeBrowser(addressOf(def, instanceOf(state)), state.pid);
      await terminateProcessGroup(state.pid);
      await runStop(def, instanceOf(state));
      if (!state.saved_profile && state.profile) removeFolder(state.profile);
    },
    attach: (state, url, view, onStuckTabsClosed, onPageClosed, sessionId, rememberTab) =>
      attachServed(
        {
          address: addressOf(def, instanceOf(state)),
          compat: def.compat ?? false,
          dedupe: def.dedupe_targets ?? false,
          // Uploads go as paths: some browsers cannot be given a file's contents (Obscura 0.2.8).
          sameHost: true,
        },
        { state, url, view, onStuckTabsClosed, onPageClosed, sessionId, rememberTab },
      ),
  };
}
