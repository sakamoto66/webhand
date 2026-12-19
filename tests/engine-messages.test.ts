/** The browser lists in refusals. These are their exact words. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { home } from "../src/core/workspace.ts";
import { probes } from "../src/engines/windows-host.ts";
import { commandExit } from "./helpers.ts";
import { isolate } from "./jev.ts";

let cleanup: () => Promise<void>;

beforeEach(() => {
  ({ cleanup } = isolate());
  mkdirSync(home(), { recursive: true });
  writeFileSync(join(home(), "browsers.json"), JSON.stringify({ browsers: { mine: { type: "local", command: "x" } } }));
  vi.spyOn(probes, "onWsl").mockReturnValue(true);
  vi.spyOn(probes, "windowsChrome").mockReturnValue("chrome.exe");
  vi.spyOn(probes, "networkingMode").mockReturnValue("mirrored");
});

afterEach(async () => {
  await cleanup();
});

const runDo = (...argv: string[]) => commandExit("do", "--goal", "g", "--url", "https://example.test/", ...argv);

test.each([
  [
    ["--engine", "mine", "--download-dir", "."],
    "`files` and `download_dir` need a local Chrome (browser chrome, chrome:windows, or headless-shell)",
  ],
  [
    ["--engine", "mine", "--har", "run.har"],
    "`har` needs Chrome or headless-shell (browser chrome, chrome:windows, or headless-shell)",
  ],
  [
    ["--engine", "chrome:windows", "--download-dir", "."],
    "`download_dir` needs Linux Chrome (browser chrome or headless-shell): the Windows Chrome cannot save to its paths",
  ],
  [
    ["--engine", "mine", "--mode", "explore", "--allow-domain", "example.test"],
    'mode "explore" needs a local Linux Chrome (browser chrome or headless-shell)',
  ],
])("do %j says which engines to use", async (argv, message) => {
  expect(await runDo(...argv)).toBe(message);
});
