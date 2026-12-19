// biome-ignore-all lint/suspicious/noTemplateCurlyInString: ${VAR} is browsers.json syntax.
/** `local` and `url` browsers through the real daemon, with a headless Chrome standing in for the command. */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { OK } from "../../src/commands/context.ts";
import { home } from "../../src/core/workspace.ts";
import { shellProbe } from "../../src/engines/headless-shell.ts";
import { engineFor } from "../../src/engines/index.ts";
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

test("doctor --browser checks tabs through the daemon too", async () => {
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

test("doctor --browser reports a browser that does not start", async () => {
  const ran = await cli("doctor", "--browser", "nope", "--json");
  const report = JSON.parse(ran.out);
  expect(report.ready).toBe(false);
  expect(report.checks.at(-1)).toMatchObject({ name: "start", status: "FAIL" });
});
