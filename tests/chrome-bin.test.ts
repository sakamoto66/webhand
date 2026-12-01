/** Unit tests for generic Chromium binary and launch-argument overrides (WEBHAND_CHROME_BIN / WEBHAND_CHROME_ARGS). */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { SessionError } from "../src/core/errors.ts";
import { chooseChrome, chrome, chromeArgs, parseChromeArgs, probes } from "../src/engines/chrome.ts";
import { shellProbe } from "../src/engines/headless-shell.ts";
import { chooseEngine } from "../src/engines/index.ts";

test("parseChromeArgs handles empty, whitespace, quotes, escapes, and unclosed quotes", () => {
  expect(parseChromeArgs(undefined)).toEqual([]);
  expect(parseChromeArgs("")).toEqual([]);
  expect(parseChromeArgs("   \t\n  ")).toEqual([]);
  expect(parseChromeArgs("--fingerprint=12345 --no-sandbox")).toEqual(["--fingerprint=12345", "--no-sandbox"]);
  expect(parseChromeArgs(`--proxy-server="http://127.0.0.1:8080" '--user-agent=Mozilla/5.0 (Linux)'`)).toEqual([
    "--proxy-server=http://127.0.0.1:8080",
    "--user-agent=Mozilla/5.0 (Linux)",
  ]);
  expect(parseChromeArgs(String.raw`--label=hello\ world "--quoted=\"x\"\\y" '--literal=\n'`)).toEqual([
    "--label=hello world",
    String.raw`--quoted="x"\y`,
    String.raw`--literal=\n`,
  ]);
  expect(() => parseChromeArgs('--flag="unclosed')).toThrow(SessionError);
  expect(() => parseChromeArgs('--flag="unclosed')).toThrow(/unclosed quote/);
});

test("chromeArgs inserts extraArgs immediately before about:blank for headless and headed", () => {
  const extraArgs = ["--fingerprint=12345", "--no-sandbox"];
  const headless = chromeArgs("/opt/cloak/chrome", "/tmp/p", { headed: false, extraArgs });
  expect(headless).toContain("--headless=new");
  expect(headless.slice(-3)).toEqual(["--fingerprint=12345", "--no-sandbox", "about:blank"]);

  const headed = chromeArgs("/opt/cloak/chrome", "/tmp/p", { headed: true, extraArgs });
  expect(headed).not.toContain("--headless=new");
  expect(headed.slice(-3)).toEqual(["--fingerprint=12345", "--no-sandbox", "about:blank"]);
});

test("chooseEngine keeps chrome for auto when WEBHAND_CHROME_BIN is set, while explicit headless-shell stays", () => {
  vi.spyOn(shellProbe, "binary").mockReturnValue("/opt/chrome-headless-shell");
  vi.stubEnv("WEBHAND_CHROME_BIN", "/opt/cloak/chrome");
  const plain = { headed: false, profile: null, chrome: "auto" };
  expect(chooseEngine("auto", plain)).toBe("chrome");
  expect(chooseEngine("headless-shell", plain)).toBe("headless-shell");
});

test("chooseChrome auto returns linux on WSL when WEBHAND_CHROME_BIN is set, while windows still checks Windows Chrome", () => {
  vi.spyOn(probes, "onWsl").mockReturnValue(true);
  vi.spyOn(probes, "windowsChrome").mockReturnValue(null);
  vi.stubEnv("WEBHAND_CHROME_BIN", "/opt/cloak/chrome");
  expect(chooseChrome("auto")).toEqual(["linux", null]);
  expect(() => chooseChrome("windows")).toThrow(/chrome\.exe was not found on Windows/);
});

test("chrome.start throws SessionError when WEBHAND_CHROME_BIN points to a missing file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "webhand-bin-test-"));
  try {
    const missing = join(dir, "does-not-exist");
    vi.stubEnv("WEBHAND_CHROME_BIN", missing);
    await expect(chrome.start({ headed: false, profile: null, chrome: "linux", startupMs: 1000 })).rejects.toThrow(
      /WEBHAND_CHROME_BIN was not found/,
    );

    // A directory path is not a file either.
    vi.stubEnv("WEBHAND_CHROME_BIN", dir);
    await expect(chrome.start({ headed: false, profile: null, chrome: "linux", startupMs: 1000 })).rejects.toThrow(
      /WEBHAND_CHROME_BIN was not found/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
