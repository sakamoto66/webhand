/** The CloakBrowser container research/batch holds. Real Docker and the license API are never reached. */

import { expect, test, vi } from "vitest";
import { cloakbrowserProbes, registerResearchBrowsers, waitForAvailableSeat } from "../research/lib/cloakbrowser.ts";
import { startCloakBrowserContainer } from "../research/lib/cloakbrowser-container.ts";
import { dockerProbes, parseDockerArgs } from "../research/lib/docker.ts";
import { loadBrowsers } from "../src/engines/config.ts";

function clock() {
  let now = 0;
  vi.spyOn(cloakbrowserProbes, "now").mockImplementation(() => now);
  vi.spyOn(cloakbrowserProbes, "jitterMs").mockReturnValue(0);
  return vi.spyOn(cloakbrowserProbes, "sleep").mockImplementation(async (ms) => {
    now += ms;
  });
}

test("waits for a license seat, and gives up after the wait budget", async () => {
  vi.stubEnv("CLOAKBROWSER_LICENSE_KEY", "cb_wait_key");
  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_SEAT_WAIT_MS", "20000");
  const sleep = clock();
  const seats = vi
    .spyOn(cloakbrowserProbes, "querySeats")
    .mockResolvedValueOnce({ active: 1, limit: 1 })
    .mockResolvedValueOnce({ active: 1, limit: 1 })
    .mockResolvedValueOnce({ active: 0, limit: 1 });
  expect(await waitForAvailableSeat()).toBe(true);
  expect(seats).toHaveBeenCalledTimes(3);
  expect(sleep).toHaveBeenCalledTimes(2);

  seats.mockResolvedValue({ active: 1, limit: 1 });
  await expect(waitForAvailableSeat()).rejects.toThrow(/session limit reached \(1\/1\)/);
});

test("parseDockerArgs splits quoted arguments and rejects unterminated quotes", () => {
  expect(parseDockerArgs(undefined)).toEqual([]);
  expect(parseDockerArgs("  ")).toEqual([]);
  expect(parseDockerArgs(`--label 'a b' --env="c d" --flag`)).toEqual(["--label", "a b", "--env=c d", "--flag"]);
  expect(() => parseDockerArgs(`--broken "unclosed`)).toThrow(/Unterminated quote/);
});

test("startCloakBrowserContainer runs a disposable container, hides the license key, and stops gracefully", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-parent");
  const waitForReady = vi.spyOn(cloakbrowserProbes, "waitForReady").mockResolvedValue();
  const order: string[] = [];
  const stopContainer = vi.spyOn(dockerProbes, "stopContainer").mockImplementation(async () => {
    order.push("stop");
  });
  const removeContainer = vi.spyOn(dockerProbes, "removeContainer").mockImplementation(async () => {
    order.push("remove");
  });
  vi.stubEnv("CLOAKBROWSER_LICENSE_KEY", "cb_parent_secret");

  const handle = await startCloakBrowserContainer();
  const [, runArgs] = runContainer.mock.calls[0];
  expect(runArgs).toContain("wiz-browser-cloakbrowser-cache:/root/.cloakbrowser");
  expect(runArgs).toContain("CLOAKBROWSER_LICENSE_KEY");
  expect(runArgs.join(" ")).not.toContain("cb_parent_secret");
  expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(waitForReady).toHaveBeenCalledWith(handle.url, 60_000);

  await handle.stop();
  expect(stopContainer).toHaveBeenCalledWith("/usr/bin/docker", handle.container, 12);
  expect(removeContainer).toHaveBeenCalledWith("/usr/bin/docker", handle.container);
  expect(order).toEqual(["stop", "remove"]);

  const fixtureHandle = await startCloakBrowserContainer({
    fixtureDirs: [{ hostPath: "/tmp/fixtures", mountPath: "tasks/fixtures" }],
  });
  const [, fixtureArgs] = runContainer.mock.calls[1];
  expect(fixtureArgs).toContain("/tmp/fixtures:/srv/wiz-browser/tasks/fixtures:ro");
  expect(fixtureArgs.slice(-2)[0]).toBe("-c");
  expect(fixtureArgs.at(-1)).toContain("http.server --bind 127.0.0.1 18080");
  expect(fixtureArgs.at(-1)).toContain("exec cloakserve");
  expect(fixtureHandle.fixtureBaseUrl).toBe("http://127.0.0.1:18080");
});

test("the batch's container is the browser docker:cloakbrowser, only when its address was passed", () => {
  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_URL", "");
  registerResearchBrowsers();
  expect(loadBrowsers().entries.has("docker:cloakbrowser")).toBe(false);
  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_URL", "http://127.0.0.1:9222");
  registerResearchBrowsers();
  expect(loadBrowsers().entries.get("docker:cloakbrowser")?.def.type).toBe("remote");
});
