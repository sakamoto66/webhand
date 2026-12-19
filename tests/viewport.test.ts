/** Unit tests for viewport parsing, WIZ_BROWSER_VIEWPORT env resolution, precedence, and the window size. */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_VIEWPORT,
  envViewport,
  formatViewport,
  parseViewport,
  resolveViewport,
} from "../src/browser/viewport.ts";
import { PlaybookError, SessionError } from "../src/core/errors.ts";
import { builtinDefs } from "../src/engines/config.ts";
import { localCommand } from "../src/engines/local.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("viewport parsing and resolution", () => {
  test("DEFAULT_VIEWPORT is 1280x720", () => {
    expect(DEFAULT_VIEWPORT).toEqual({ width: 1280, height: 720 });
    expect(formatViewport(DEFAULT_VIEWPORT)).toBe("1280x720");
  });

  test("parseViewport accepts WIDTHxHEIGHT strings and { width, height } objects", () => {
    expect(parseViewport("1440x900", "test")).toEqual({ width: 1440, height: 900 });
    expect(parseViewport(" 1024 X 768 ", "test")).toEqual({ width: 1024, height: 768 });
    expect(parseViewport({ width: 1366, height: 768 }, "test")).toEqual({ width: 1366, height: 768 });
  });

  test("parseViewport rejects invalid formats, non-integers, and out-of-range values", () => {
    expect(() => parseViewport("1280", "test")).toThrow(SessionError);
    expect(() => parseViewport("wide x tall", "test")).toThrow(/WIDTHxHEIGHT/);
    expect(() => parseViewport({ width: 1280.5, height: 720 }, "test")).toThrow(/integers/);
    expect(() => parseViewport("199x720", "test")).toThrow(/between 200 and 8192/);
    expect(() => parseViewport("1280x9000", "test")).toThrow(/between 200 and 8192/);
    expect(() => parseViewport(["1280", "720"], "svc", (m) => new PlaybookError(m))).toThrow(PlaybookError);
  });

  test("envViewport reads WIZ_BROWSER_VIEWPORT when set and returns null when empty", () => {
    vi.stubEnv("WIZ_BROWSER_VIEWPORT", "");
    expect(envViewport()).toBeNull();
    vi.stubEnv("WIZ_BROWSER_VIEWPORT", "1000x600");
    expect(envViewport()).toEqual({ width: 1000, height: 600 });
    vi.stubEnv("WIZ_BROWSER_VIEWPORT", "bad");
    expect(() => envViewport()).toThrow(/WIZ_BROWSER_VIEWPORT/);
  });

  test("resolveViewport follows service > WIZ_BROWSER_VIEWPORT > DEFAULT_VIEWPORT and validates env", () => {
    vi.stubEnv("WIZ_BROWSER_VIEWPORT", "");
    expect(resolveViewport()).toEqual({ width: 1280, height: 720 });

    vi.stubEnv("WIZ_BROWSER_VIEWPORT", "1000x600");
    expect(resolveViewport()).toEqual({ width: 1000, height: 600 });
    expect(resolveViewport({ width: 1440, height: 900 })).toEqual({ width: 1440, height: 900 });

    vi.stubEnv("WIZ_BROWSER_VIEWPORT", "invalid");
    expect(() => resolveViewport({ width: 1440, height: 900 })).toThrow(/WIZ_BROWSER_VIEWPORT/);
  });

  test("the window adds 87px of browser UI only for full Chrome", () => {
    const viewport = { width: 1440, height: 900 };
    const args = (name: "chrome" | "headless-shell") =>
      localCommand(builtinDefs()[name], { port: 1, id: "x" }, { viewport, dataDir: "/tmp/p" }).args;
    expect(args("chrome")).toContain("--window-size=1440,987");
    expect(args("headless-shell")).toContain("--window-size=1440,900");
  });
});
