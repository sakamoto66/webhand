/** The engine lists in refusals come from the engines' capabilities. These are their exact words. */

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { probes } from "../src/engines/windows-host.ts";
import { commandExit } from "./helpers.ts";
import { isolate } from "./jev.ts";

let cleanup: () => Promise<void>;

beforeEach(() => {
  ({ cleanup } = isolate());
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
    ["--engine", "obscura", "--download-dir", "."],
    "--file and --download-dir need a local Chrome (--engine chrome, chrome:windows, or headless-shell)",
  ],
  [
    ["--engine", "obscura", "--har", "run.har"],
    "--har needs Chrome or headless-shell (--engine chrome, chrome:windows, or headless-shell)",
  ],
  [
    ["--engine", "chrome:windows", "--download-dir", "."],
    "--download-dir needs Linux Chrome (--engine chrome or headless-shell): the Windows Chrome cannot save to its paths",
  ],
  [
    ["--engine", "lightpanda", "--mode", "explore", "--allow-domain", "example.test"],
    "--mode explore needs a local Linux Chrome (--engine chrome or headless-shell)",
  ],
])("do %j says which engines to use", async (argv, message) => {
  expect(await runDo(...argv)).toBe(message);
});
