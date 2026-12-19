// biome-ignore-all lint/suspicious/noTemplateCurlyInString: ${VAR} is browsers.json syntax.
/** `local` and `url` browsers through real connections, with a headless Chrome standing in for the command. */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import type { Driver as RemoteBrowser } from "../../src/browser/driver.ts";
import { Browser } from "../../src/browser/index.ts";
import { OK } from "../../src/commands/context.ts";
import { checkDomainGuard } from "../../src/commands/doctor-guard.ts";
import { home } from "../../src/core/workspace.ts";
import { shellProbe } from "../../src/engines/headless-shell.ts";
import { engineFor } from "../../src/engines/index.ts";
import {
  closeAllPersistentSessions,
  enablePersistentMode,
  executeInspect,
  executePlaybook,
  executeSession,
  type InspectInput,
} from "../../src/service/index.ts";
import { liveDriverFor } from "../../src/service/runtime.ts";
import * as session from "../../src/storage/session.ts";
import { cli, processGone, tmpPath } from "../helpers.ts";

const PAGE = "data:text/html,<title>Daemon</title><button>Go</button>";

test("a local command is started on its port, driven, stopped, and its stop command run", async () => {
  const binary = shellProbe.binary() ?? "google-chrome";
  const dir = tmpPath();
  const stopped = join(dir, "stopped");
  vi.stubEnv("WIZ_TEST_SECRET", "hidden-value");
  mkdirSync(home(), { recursive: true });
  writeFileSync(
    join(home(), "browsers.json"),
    JSON.stringify({
      browsers: {
        mine: {
          type: "local",
          command: binary,
          args: ["--headless=new", "--remote-debugging-port={port}", `--user-data-dir=${dir}/p`, "about:blank"],
          env: { SECRET: "${WIZ_TEST_SECRET}" },
          stop: { command: "touch", args: [stopped] },
          startup_ms: 30_000,
        },
      },
    }),
  );
  const state = await session.startChrome({ engine: "mine" });
  try {
    expect(state).toMatchObject({ engine: "mine", saved_profile: null });
    expect(JSON.stringify(state)).not.toContain("hidden-value");
    const driver = await engineFor(state.engine, state.browser).attach(state, PAGE);
    const page = await driver.observe();
    expect(page.actions.some((action: { label: string }) => action.label === "Go")).toBe(true);
    await driver.close();
  } finally {
    await session.stopChrome(state);
  }
  await processGone(state.pid);
  expect(existsSync(stopped)).toBe(true);
}, 60_000);

test("doctor --browser starts, clicks and stops the browser without an API key", async () => {
  vi.spyOn(process, "cwd").mockReturnValue(tmpPath()); // Not the checkout's own .wiz-browser.
  vi.stubEnv("TYPESAFE_API_KEY", "");
  const ran = await cli("doctor", "--browser", "chrome", "--json");
  const report = JSON.parse(ran.out);
  expect(report.checks.map((check: { name: string; status: string }) => `${check.name}:${check.status}`)).toEqual([
    "browsers:INFO",
    "start:OK",
    "connect:OK",
    "observe:OK",
    "click:OK",
    "screenshot:OK",
    "second tab:OK",
    "window.open:OK",
    "stop:OK",
  ]);
  expect(ran.code).toBe(OK);
}, 60_000);

test("doctor --browser checks tabs on a local browser too", async () => {
  const binary = shellProbe.binary() ?? "google-chrome";
  mkdirSync(home(), { recursive: true });
  writeFileSync(
    join(home(), "browsers.json"),
    JSON.stringify({
      browsers: {
        mine: {
          type: "local",
          command: binary,
          args: ["--headless=new", "--remote-debugging-port={port}", `--user-data-dir=${tmpPath()}/p`, "about:blank"],
          startup_ms: 30_000,
        },
      },
    }),
  );
  const ran = await cli("doctor", "--browser", "mine", "--json");
  const checks: { name: string; status: string }[] = JSON.parse(ran.out).checks;
  expect(checks.filter((check) => ["second tab", "window.open"].includes(check.name))).toEqual([
    expect.objectContaining({ name: "second tab", status: "OK" }),
    expect.objectContaining({ name: "window.open", status: "OK" }),
  ]);
  expect(ran.code).toBe(OK);
}, 60_000);

test("browser_inspect manages the tabs of a local browser, within allowed_domains", async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(`<title>${request.url?.slice(1)}</title><p>ok</p>`);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  const at = (path: string, host = "127.0.0.1") => `http://${host}:${port}/${path}`;
  const binary = shellProbe.binary() ?? "google-chrome";
  mkdirSync(home(), { recursive: true });
  writeFileSync(
    join(home(), "browsers.json"),
    JSON.stringify({
      browsers: {
        mine: {
          type: "local",
          command: binary,
          args: ["--headless=new", "--remote-debugging-port={port}", `--user-data-dir=${tmpPath()}/p`, "about:blank"],
          startup_ms: 30_000,
          allowed_domains: true,
        },
      },
    }),
  );
  const state = await session.startChrome({ engine: "mine" });
  session.save({ ...state, log: join(tmpPath(), "run.jsonl"), history: [], allowed_domains: ["127.0.0.1"] });
  const tabs = async (input: Omit<InspectInput, "what">) => {
    const result = await executeInspect({ what: "tabs", ...input });
    return result.tabs?.map((tab) => `${tab.active ? "*" : ""}${tab.title}`);
  };
  try {
    enablePersistentMode(true); // As the MCP server holds it: one connection, so the tabs keep their order.
    await tabs({});
    const held = liveDriverFor(session.id()) as RemoteBrowser;
    await held.goto(at("first"));

    expect(await tabs({ tab_action: "new", url: at("second") })).toEqual(["first", "*second"]);
    expect(await tabs({ tab_action: "switch", tab_index: 1 })).toEqual(["*first", "second"]);
    expect(await tabs({ tab_action: "switch", tab_index: 2 })).toEqual(["first", "*second"]);
    // The guard follows the run to the tab it is on.
    await expect(held.goto(at("outside", "localhost"))).rejects.toThrow();
    expect(await tabs({ tab_action: "close", tab_index: 2 })).toEqual(["*first"]);
    await expect(tabs({ tab_action: "new", url: at("outside", "localhost") })).rejects.toThrow();
    await expect(tabs({ tab_action: "close", tab_index: 9 })).rejects.toThrow("Cannot close tab");
  } finally {
    await closeAllPersistentSessions();
    enablePersistentMode(false);
    await session.stopChrome(state).catch(() => {});
    server.close();
  }
}, 60_000);

test("doctor --browser reports a browser that does not start", async () => {
  const ran = await cli("doctor", "--browser", "nope", "--json");
  const report = JSON.parse(ran.out);
  expect(report.ready).toBe(false);
  expect(report.checks.at(-1)).toMatchObject({ name: "start", status: "FAIL" });
});

test("a local browser keeps a saved profile, and shows a window, only as its definition says", async () => {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? "");
    response.writeHead(200, { "content-type": "text/html" }).end("<title>Profile</title>");
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const binary = shellProbe.binary() ?? "google-chrome";
  const dir = tmpPath();
  const args = ["--headless=new", "--remote-debugging-port={port}", `--user-data-dir=${dir}/p`];
  const chrome = {
    type: "local",
    command: binary,
    args: [...args, "{profile_args}", "about:blank"],
    startup_ms: 30_000,
  };
  mkdirSync(home(), { recursive: true });
  writeFileSync(
    join(home(), "browsers.json"),
    JSON.stringify({
      browsers: {
        // The later --user-data-dir wins, so a run without a profile stays in the throwaway folder.
        mine: { ...chrome, profile: { args: ["--user-data-dir={profile}"] }, headed: { args: [] } },
        bare: chrome,
      },
    }),
  );
  await expect(session.startChrome({ engine: "bare", profile: "work" })).rejects.toThrow("has no saved profile");
  await expect(session.startChrome({ engine: "bare", headed: true })).rejects.toThrow("has no window");

  const cookies = async (profile: string | null, set?: string) => {
    const state = await session.startChrome({ engine: "mine", profile });
    try {
      const driver = await engineFor(state.engine, state.browser).attach(state, url);
      if (set) await driver.evaluate(`document.cookie = "${set}; max-age=3600"`);
      const read = await driver.evaluate("document.cookie");
      await driver.close();
      return read;
    } finally {
      await session.stopChrome(state);
    }
  };
  try {
    await cookies("work", "kept=1");
    expect(await cookies("work")).toBe("kept=1");
    expect(await cookies(null)).toBe("");
    expect(await executeSession({ action: "profile_list", browser: "mine" })).toMatchObject({ profiles: ["work"] });
    await expect(executeSession({ action: "profile_list", browser: "bare" })).rejects.toThrow("no saved profile");
    await executeSession({ action: "profile_delete", browser: "mine", name: "work" });
    expect(await cookies("work")).toBe("");

    // Sign-in: it waits until the person closes the window, which ends the browser (only the one on this folder here).
    const login = executeSession({ action: "profile_login", browser: "mine", name: "signin", url: `${url}signin` });
    const folder = join(home(), "state", "browser-profiles", "mine", "signin");
    await vi.waitFor(() => expect(asked).toContain("/signin"), { timeout: 30_000 });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    execFileSync("pkill", ["-f", "--", `--user-data-dir=${folder}`]);
    expect(await login).toMatchObject({ action: "profile_login" });

    vi.stubEnv("WIZ_BROWSER_ENGINE", "bare");
    await expect(executePlaybook({ action: "record", id: "a/b", url })).rejects.toThrow("has no window");

    const shown = await session.startChrome({ engine: "mine", headed: true });
    expect(shown.headed).toBe(true);
    await session.stopChrome(shown);
  } finally {
    server.close();
  }
}, 120_000);

test("doctor --browser tries what allowed_domains: true promises, and a local browser blocks window.open", async () => {
  const binary = shellProbe.binary() ?? "google-chrome";
  mkdirSync(home(), { recursive: true });
  writeFileSync(
    join(home(), "browsers.json"),
    JSON.stringify({
      browsers: {
        mine: {
          type: "local",
          command: binary,
          args: ["--headless=new", "--remote-debugging-port={port}", `--user-data-dir=${tmpPath()}/p`, "about:blank"],
          startup_ms: 30_000,
          allowed_domains: true,
        },
      },
    }),
  );
  const ran = await cli("doctor", "--browser", "mine", "--json");
  const checks: { name: string; status: string }[] = JSON.parse(ran.out).checks;
  expect(checks.find((check) => check.name === "allowed_domains")).toMatchObject({ status: "OK" });
  expect(ran.code).toBe(OK);
}, 90_000);

test("the allowed_domains check fails a browser that does not block, and only warns when it cannot tell", async () => {
  const browser = await Browser.open("about:blank");
  try {
    browser.guardDocuments = async () => {};
    expect(await checkDomainGuard(browser)).toMatchObject({
      status: "FAIL",
      detail: expect.stringContaining("a redirect and window.open"),
    });
    browser.goto = async () => {}; // As from a container: the test server never hears from it.
    expect(await checkDomainGuard(browser)).toMatchObject({ status: "WARN" });
  } finally {
    await browser.close();
  }
}, 60_000);

test("doctor --browser tries files, download_dir and har on a local browser", async () => {
  const binary = shellProbe.binary() ?? "google-chrome";
  mkdirSync(home(), { recursive: true });
  writeFileSync(
    join(home(), "browsers.json"),
    JSON.stringify({
      browsers: {
        mine: {
          type: "local",
          command: binary,
          args: ["--headless=new", "--remote-debugging-port={port}", `--user-data-dir=${tmpPath()}/p`, "about:blank"],
          startup_ms: 30_000,
        },
      },
    }),
  );
  const ran = await cli("doctor", "--browser", "mine", "--json");
  const checks: { name: string; status: string }[] = JSON.parse(ran.out).checks;
  for (const name of ["files", "download_dir", "har"]) {
    expect(checks.find((check) => check.name === name)).toMatchObject({ status: "OK" });
  }
  expect(readdirSync(process.cwd()).filter((entry) => entry.startsWith(".wiz-browser-doctor-"))).toEqual([]);
}, 90_000);

test("a local browser with allowed_domains explores, and one with headed is recorded", async () => {
  vi.spyOn(process, "cwd").mockReturnValue(tmpPath());
  const binary = shellProbe.binary() ?? "google-chrome";
  mkdirSync(home(), { recursive: true });
  writeFileSync(
    join(home(), "browsers.json"),
    JSON.stringify({
      browsers: {
        mine: {
          type: "local",
          command: binary,
          args: ["--headless=new", "--remote-debugging-port={port}", `--user-data-dir=${tmpPath()}/p`, "about:blank"],
          startup_ms: 30_000,
          headed: { args: [] },
          allowed_domains: true,
        },
      },
    }),
  );
  const ran = await cli("doctor", "--browser", "mine", "--json");
  const checks: { name: string; status: string }[] = JSON.parse(ran.out).checks;
  expect(checks.find((check) => check.name === "explore")).toMatchObject({ status: "OK" });

  const page = join(tmpPath(), "form.html");
  writeFileSync(page, "<title>Form</title><button>Go</button>");
  vi.stubEnv("WIZ_BROWSER_ENGINE", "mine");
  try {
    enablePersistentMode(true);
    await executePlaybook({ action: "record_start", id: "local-record", url: pathToFileURL(page).href });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stopped = await executePlaybook({ action: "record_stop", id: "local-record", save: false });
    expect(stopped.counts?.page).toBeGreaterThan(0);
  } finally {
    enablePersistentMode(false);
  }
}, 60_000);
