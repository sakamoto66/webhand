/** `local` and `url` browsers through the real daemon, with a headless Chrome standing in for the command. */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { home } from "../../src/core/workspace.ts";
import { shellProbe } from "../../src/engines/headless-shell.ts";
import { engineFor } from "../../src/engines/index.ts";
import * as session from "../../src/storage/session.ts";
import { processGone, tmpPath } from "../helpers.ts";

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
