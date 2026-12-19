/**
 * The browser checks of `wiz-browser doctor`: what browsers.json defines, and (--browser NAME) whether that browser
 * can really be started, read, clicked and stopped, (as warnings) hold a second tab, and enforce allowed_domains when
 * its definition says so. Jev is never called.
 */

import { type BrowserDef, browserEnv, expand, expandAll, loadBrowsers } from "../engines/config.ts";
import { engineFor } from "../engines/index.ts";
import { isFile, which } from "../engines/process.ts";
import type { Driver } from "../ipc/remote.ts";
import { resolveEngine } from "../service/runtime.ts";
import * as session from "../storage/session.ts";
import { deps } from "./context.ts";
import { checkDomainGuard } from "./doctor-guard.ts";

export interface DoctorCheck {
  name: string;
  status: "OK" | "WARN" | "FAIL" | "INFO";
  detail: string;
  fix?: string;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What would stop a definition from starting: an unset variable or a missing command. null when nothing is seen. */
function problem(def: BrowserDef): string | null {
  try {
    const env = browserEnv(def);
    const filled = (values: (string | undefined)[]) => {
      for (const value of values) if (value) expand(value, env);
    };
    if (def.type === "remote") {
      expandAll(def.headers, env);
      filled([def.url, def.session?.create.url, def.session?.delete?.url]);
      return null;
    }
    const asked = def.ref ? [] : [...(def.profile?.args ?? []), ...(def.headed?.args ?? [])];
    filled([def.command, ...(def.args ?? []), ...asked]);
    if (!def.command) return null;
    const command = expand(def.command, env);
    return isFile(command) || which(command) ? null : `${command} was not found`;
  } catch (error) {
    return message(error);
  }
}

/** A broken file fails; a definition that cannot start on this machine only warns, as others still work. */
export function checkBrowsers(): DoctorCheck {
  try {
    const { entries, fallback } = loadBrowsers();
    if (fallback && fallback !== "auto") engineFor(fallback);
    if (!entries.size) return { name: "browsers", status: "INFO", detail: "no browsers.json (built-in Chrome only)" };
    const problems: string[] = [];
    const listed = [...entries].map(([name, { def, source }]) => {
      const found = problem(def);
      if (found) problems.push(`${name}: ${found}`);
      const kind = def.type === "local" && def.ref ? `local, ref ${def.ref}` : def.type;
      return `${name} (${kind}, ${source})`;
    });
    const detail = `${listed.join("; ")}${fallback ? `; default ${fallback}` : ""}`;
    return problems.length
      ? { name: "browsers", status: "WARN", detail: `${detail}. Cannot start here: ${problems.join("; ")}` }
      : { name: "browsers", status: "OK", detail };
  } catch (error) {
    return { name: "browsers", status: "FAIL", detail: message(error), fix: "Fix browsers.json." };
  }
}

const BUTTON = "wiz-browser check";
const CLICKED = "wiz-browser clicked";
/** A page made in about:blank, so no server is needed and nothing is fetched. */
const MAKE_PAGE = `document.body.innerHTML = '<button onclick="this.textContent=\\'${CLICKED}\\'">${BUTTON}</button>'`;
const OPENER = "wiz-browser open window";
const MAKE_OPENER = `document.body.innerHTML = '<button onclick="window.open(\\'about:blank\\')">${OPENER}</button>'`;
/** A browser without tabs may never answer, so the tab checks give up. */
const TAB_MS = 10_000;

async function within<T>(ms: number, run: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} seconds`)), ms);
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function observed(driver: Driver, label: string) {
  const page = await driver.observe();
  const action = page.actions.find((candidate: { label?: string }) => candidate.label === label);
  if (!action) throw new Error(`the page does not show "${label}"`);
  return { page, action };
}

/** The button made by MAKE_PAGE, pressed, with the change read back. */
async function clickButton(driver: Driver, read: Awaited<ReturnType<typeof observed>>) {
  await driver.act(read.action, read.page);
  await observed(driver, CLICKED);
}

async function checkSecondTab(driver: Driver): Promise<void> {
  await driver.openTab();
  await driver.evaluate(MAKE_PAGE);
  await clickButton(driver, await observed(driver, BUTTON));
}

async function checkWindowOpen(driver: Driver): Promise<void> {
  await driver.evaluate(MAKE_OPENER);
  const { page, action } = await observed(driver, OPENER);
  const before = page.tabs?.count ?? 1;
  await driver.act(action, page);
  const after = (await driver.observe()).tabs?.count ?? 1;
  if (after <= before) throw new Error("window.open made no tab that can be switched to");
}

/**
 * Each step in order; after one fails only the stop still runs. The screenshot and tab steps only warn, and each
 * of them runs whatever the others gave.
 */
export async function checkLiveBrowser(asked: string): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  /** null when the step failed. */
  async function step<T>(name: string, run: () => Promise<[string, T]>, onFailure: "FAIL" | "WARN" = "FAIL") {
    try {
      const [detail, value] = await run();
      checks.push({ name, status: "OK", detail });
      return value;
    } catch (error) {
      checks.push({ name, status: onFailure, detail: message(error) });
      return null;
    }
  }

  const state = await step("start", async () => {
    const engine = resolveEngine({ browser: asked });
    const started = await deps.startChrome({ engine });
    const where = started.cdp ? " (a remote browser: this check connects to it)" : "";
    return [`${engine} started${where}`, started];
  });
  if (!state) return checks;

  let driver: Driver | null = null;
  const tried = async () => {
    driver = await step("connect", async () => {
      const connected = await engineFor(state.engine, state.browser ?? null).attach(state, "about:blank");
      await connected.evaluate(MAKE_PAGE);
      return ["connected", connected];
    });
    const used = driver;
    if (!used) return;
    const read = await step("observe", async () => ["read the page", await observed(used, BUTTON)]);
    if (!read) return;
    const clicked = await step("click", async () => {
      await clickButton(used, read);
      return ["clicked and saw the change", true];
    });
    if (!clicked) return;
    await step("screenshot", async () => [`${(await used.screenshot()).length} bytes`, true], "WARN");
    const second = async () => {
      await within(TAB_MS, checkSecondTab(used));
      return ["opened one and clicked in it", true] as [string, boolean];
    };
    await step("second tab", second, "WARN");
    const popup = async () => {
      await within(TAB_MS, checkWindowOpen(used));
      return ["the new window can be switched to", true] as [string, boolean];
    };
    await step("window.open", popup, "WARN");
    const def = state.browser;
    if (def?.type === "local" && !def.ref && def.allowed_domains) {
      try {
        checks.push({ name: "allowed_domains", ...(await within(TAB_MS * 2, checkDomainGuard(used))) });
      } catch (error) {
        checks.push({ name: "allowed_domains", status: "WARN", detail: `not verified: ${message(error)}` });
      }
    }
  };
  await tried();
  await step("stop", async () => {
    await (driver as Driver | null)?.close().catch(() => {});
    await session.stopChrome(state);
    return ["stopped", true];
  });
  return checks;
}
