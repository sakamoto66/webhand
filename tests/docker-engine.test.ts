/** Unit tests for Docker-backed CDP engines (docker, cloakbrowser, kitesurf-docker). Real Docker is never invoked. */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { startCloakBrowserContainer } from "../research/lib/cloakbrowser-container.ts";
import { SessionError } from "../src/core/errors.ts";
import { cloakbrowserProbes } from "../src/engines/cloakbrowser.ts";
import { dockerProbes, parseDockerArgs } from "../src/engines/docker.ts";
import { chooseEngine, hostName } from "../src/engines/index.ts";
import * as session from "../src/storage/session.ts";

function fakeSidecar() {
  const dir = mkdtempSync(join(tmpdir(), "wiz-browser-docker-test-"));
  return { pid: 999_999_999, socket: join(dir, "rpc.sock"), dir };
}

test.each(["docker:cloakbrowser", "docker:kitesurf", "docker"])(
  "%s has no saved profile and no window",
  async (engine) => {
    await expect(session.startChrome({ engine, profile: "work" })).rejects.toThrow(/no saved profile/);
    await expect(session.startChrome({ engine, headed: true })).rejects.toThrow(/no window/);
  },
);

test.each(["docker:cloakbrowser", "docker:kitesurf", "docker"])(
  "a missing docker binary is a SessionError for %s",
  async (engine) => {
    vi.spyOn(dockerProbes, "binary").mockReturnValue(null);
    await expect(session.startChrome({ engine })).rejects.toThrow(/docker was not found/);
  },
);

test("generic docker requires WIZ_BROWSER_DOCKER_IMAGE in managed mode", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  vi.stubEnv("WIZ_BROWSER_DOCKER_IMAGE", "");
  await expect(session.startChrome({ engine: "docker" })).rejects.toThrow(/WIZ_BROWSER_DOCKER_IMAGE/);
});

test("docker:cloakbrowser launches cloakhq/cloakbrowser cloakserve on loopback 9222 and hides license secret", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-1");
  const startSidecar = vi.spyOn(dockerProbes, "startSidecar").mockResolvedValue(fakeSidecar());
  vi.stubEnv("CLOAKBROWSER_LICENSE_KEY", "cb_secret_key_value");
  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_ARGS", "--memory=2g");

  const state = await session.startChrome({ engine: "docker:cloakbrowser" });

  expect(runContainer).toHaveBeenCalledTimes(1);
  const [bin, runArgs] = runContainer.mock.calls[0];
  expect(bin).toBe("/usr/bin/docker");
  expect(runArgs).toContain("run");
  expect(runArgs).toContain("-d");
  expect(runArgs).toContain("--rm");
  expect(runArgs).toContain("--shm-size=1g");
  expect(runArgs).toContain("wiz-browser-cloakbrowser-cache:/root/.cloakbrowser");
  expect(runArgs).toContain("--memory=2g");
  expect(runArgs).toContain("-e");
  expect(runArgs).toContain("CLOAKBROWSER_LICENSE_KEY");
  expect(runArgs.join(" ")).not.toContain("cb_secret_key_value");
  expect(JSON.stringify(state)).not.toContain("cb_secret_key_value");

  expect(runArgs).not.toContain("--network");
  const portArg = runArgs[runArgs.indexOf("-p") + 1];
  expect(portArg).toMatch(/^127\.0\.0\.1:\d+:9222$/);
  const hostPort = portArg.split(":")[1];
  expect(runArgs.slice(-2)).toEqual(["cloakhq/cloakbrowser", "cloakserve"]);

  const sidecarOpts = startSidecar.mock.calls[0][0];
  expect(sidecarOpts.startupMs).toBeGreaterThanOrEqual(60_000);
  const daemonArgs = sidecarOpts.args("/tmp/test.sock");
  expect(daemonArgs.slice(1, 4)).toEqual(["docker:cloakbrowser", "--endpoint", `http://127.0.0.1:${hostPort}`]);
  expect(state).toMatchObject({ engine: "docker:cloakbrowser", saved_profile: null, headed: false });
  expect(state.container).toMatch(/^wiz-browser-docker-cloakbrowser-[0-9a-f]{8}$/);
  expect(state.container).not.toContain(":");
});

test("docker:kitesurf launches ghcr.io/cloudflare/kitesurf on loopback 8787 with WS endpoint", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-2");
  const startSidecar = vi.spyOn(dockerProbes, "startSidecar").mockResolvedValue(fakeSidecar());

  const state = await session.startChrome({ engine: "docker:kitesurf" });

  const [, runArgs] = runContainer.mock.calls[0];
  let hostPort: string;
  if (process.platform === "linux") {
    expect(runArgs).not.toContain("-p");
    expect(runArgs).toContain("--network");
    expect(runArgs[runArgs.indexOf("--network") + 1]).toBe("host");
    expect(runArgs).toContain("KITESURF_HOST=127.0.0.1");
    const portEnv = runArgs.find((a) => a.startsWith("KITESURF_PORT="));
    expect(portEnv).toMatch(/^KITESURF_PORT=\d+$/);
    hostPort = (portEnv as string).split("=")[1];
  } else {
    const portArg = runArgs[runArgs.indexOf("-p") + 1];
    expect(portArg).toMatch(/^127\.0\.0\.1:\d+:8787$/);
    hostPort = portArg.split(":")[1];
  }
  expect(runArgs.at(-1)).toBe("ghcr.io/cloudflare/kitesurf");

  const daemonArgs = startSidecar.mock.calls[0][0].args("/tmp/test.sock");
  expect(daemonArgs.slice(1, 4)).toEqual([
    "docker:kitesurf",
    "--endpoint",
    `ws://127.0.0.1:${hostPort}/devtools/browser`,
  ]);
  expect(state.container).toMatch(/^wiz-browser-docker-kitesurf-[0-9a-f]{8}$/);
  expect(state.container).not.toContain(":");
});

test("generic docker omits -p and connects to containerPort when WIZ_BROWSER_DOCKER_ARGS uses --network=host", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-host");
  const startSidecar = vi.spyOn(dockerProbes, "startSidecar").mockResolvedValue(fakeSidecar());
  vi.stubEnv("WIZ_BROWSER_DOCKER_IMAGE", "myorg/browser:latest");
  vi.stubEnv("WIZ_BROWSER_DOCKER_PORT", "9444");
  vi.stubEnv("WIZ_BROWSER_DOCKER_ARGS", "--network=host");

  await session.startChrome({ engine: "docker" });

  const [, runArgs] = runContainer.mock.calls[0];
  expect(runArgs).not.toContain("-p");
  expect(runArgs).toContain("--network=host");
  const daemonArgs = startSidecar.mock.calls[0][0].args("/tmp/test.sock");
  expect(daemonArgs[3]).toBe("http://127.0.0.1:9444");
});

test("generic docker respects image, port, args, command, and CDP path env vars", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-3");
  const startSidecar = vi.spyOn(dockerProbes, "startSidecar").mockResolvedValue(fakeSidecar());
  vi.stubEnv("WIZ_BROWSER_DOCKER_IMAGE", "myorg/browser:latest");
  vi.stubEnv("WIZ_BROWSER_DOCKER_PORT", "9333");
  vi.stubEnv("WIZ_BROWSER_DOCKER_ARGS", '--label "env=dev" --cpus=2');
  vi.stubEnv("WIZ_BROWSER_DOCKER_CMD", "serve --headless");
  vi.stubEnv("WIZ_BROWSER_DOCKER_CDP_PATH", "/devtools/browser");

  await session.startChrome({ engine: "docker" });

  const [, runArgs] = runContainer.mock.calls[0];
  const portArg = runArgs[runArgs.indexOf("-p") + 1];
  expect(portArg).toMatch(/^127\.0\.0\.1:\d+:9333$/);
  const hostPort = portArg.split(":")[1];
  expect(runArgs).toContain("--label");
  expect(runArgs).toContain("env=dev");
  expect(runArgs).toContain("--cpus=2");
  expect(runArgs.slice(-3)).toEqual(["myorg/browser:latest", "serve", "--headless"]);

  const daemonArgs = startSidecar.mock.calls[0][0].args("/tmp/test.sock");
  expect(daemonArgs[3]).toBe(`ws://127.0.0.1:${hostPort}/devtools/browser`);
});

test("generic docker rejects invalid WIZ_BROWSER_DOCKER_PORT", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  vi.stubEnv("WIZ_BROWSER_DOCKER_IMAGE", "myorg/browser:latest");
  vi.stubEnv("WIZ_BROWSER_DOCKER_PORT", "99999");
  await expect(session.startChrome({ engine: "docker" })).rejects.toThrow(/between 1 and 65535/);

  vi.stubEnv("WIZ_BROWSER_DOCKER_PORT", "abc");
  await expect(session.startChrome({ engine: "docker" })).rejects.toThrow(/TCP port/);
});

test("rolls back managed container when sidecar fails to attach", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-fail");
  const removeContainer = vi.spyOn(dockerProbes, "removeContainer").mockResolvedValue();
  vi.spyOn(dockerProbes, "startSidecar").mockRejectedValue(new SessionError("CloakBrowser (Docker) did not start"));

  await expect(session.startChrome({ engine: "docker:cloakbrowser" })).rejects.toThrow(/did not start/);

  const [, runArgs] = runContainer.mock.calls[0];
  const containerName = runArgs[runArgs.indexOf("--name") + 1];
  expect(removeContainer).toHaveBeenCalledWith("/usr/bin/docker", containerName);
});

test("stop removes managed container and leaves external container alone", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-stop");
  const removeContainer = vi.spyOn(dockerProbes, "removeContainer").mockResolvedValue();
  vi.spyOn(dockerProbes, "startSidecar").mockImplementation(async () => fakeSidecar());

  const managed = await session.startChrome({ engine: "docker:kitesurf" });
  await session.stopChrome(managed);
  expect(removeContainer).toHaveBeenCalledWith("/usr/bin/docker", managed.container);

  removeContainer.mockClear();
  vi.stubEnv("WIZ_BROWSER_KITESURF_DOCKER_URL", "ws://127.0.0.1:8787/devtools/browser");
  const external = await session.startChrome({ engine: "docker:kitesurf" });
  expect(external.container).toBeUndefined();
  await session.stopChrome(external);
  expect(removeContainer).not.toHaveBeenCalled();
});

test("external URL mode attaches without docker binary and validates URL scheme", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue(null);
  const runContainer = vi.spyOn(dockerProbes, "runContainer");
  const startSidecar = vi.spyOn(dockerProbes, "startSidecar").mockImplementation(async () => fakeSidecar());

  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_URL", "http://127.0.0.1:9222");
  await session.startChrome({ engine: "docker:cloakbrowser" });
  expect(runContainer).not.toHaveBeenCalled();
  expect(startSidecar.mock.calls[0][0].args("/tmp/s.sock")[3]).toBe("http://127.0.0.1:9222/");

  vi.stubEnv("WIZ_BROWSER_CDP_URL", "ws://127.0.0.1:8787/devtools/browser");
  await session.startChrome({ engine: "docker" });
  expect(startSidecar.mock.calls[1][0].args("/tmp/s.sock")[3]).toBe("ws://127.0.0.1:8787/devtools/browser");

  vi.stubEnv("WIZ_BROWSER_DOCKER_URL", "file:///etc/passwd");
  await expect(session.startChrome({ engine: "docker" })).rejects.toThrow(/http\/https\/ws\/wss/);

  vi.stubEnv("WIZ_BROWSER_DOCKER_URL", "not a url");
  await expect(session.startChrome({ engine: "docker" })).rejects.toThrow(/valid CDP URL/);
});

test("chooseEngine never auto-selects Docker engines and hostName formats labels", () => {
  const plain = { headed: false, profile: null };
  for (const engine of ["docker:cloakbrowser", "docker:kitesurf", "docker"]) {
    expect(chooseEngine(engine, plain)).toBe(engine);
    expect(chooseEngine("auto", plain)).not.toBe(engine);
  }
  expect(hostName("docker:cloakbrowser")).toBe("CloakBrowser (Docker)");
  expect(hostName("docker:kitesurf")).toBe("Kitesurf (Docker)");
  expect(hostName("docker")).toBe("Docker");
});

test("parseDockerArgs splits quoted arguments and rejects unterminated quotes", () => {
  expect(parseDockerArgs(undefined)).toEqual([]);
  expect(parseDockerArgs("  ")).toEqual([]);
  expect(parseDockerArgs(`--label 'a b' --env="c d" --flag`)).toEqual(["--label", "a b", "--env=c d", "--flag"]);
  expect(() => parseDockerArgs(`--broken "unclosed`)).toThrow(/Unterminated quote/);
});

test("cloakbrowser waits for an available license seat before launching", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-wait");
  vi.spyOn(dockerProbes, "startSidecar").mockResolvedValue(fakeSidecar());
  vi.stubEnv("CLOAKBROWSER_LICENSE_KEY", "cb_wait_key");
  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_SEAT_WAIT_MS", "20000");

  let clock = 0;
  vi.spyOn(cloakbrowserProbes, "now").mockImplementation(() => clock);
  vi.spyOn(cloakbrowserProbes, "jitterMs").mockReturnValue(0);
  const sleep = vi.spyOn(cloakbrowserProbes, "sleep").mockImplementation(async (ms) => {
    clock += ms;
  });
  const querySeats = vi
    .spyOn(cloakbrowserProbes, "querySeats")
    .mockResolvedValueOnce({ active: 1, limit: 1 })
    .mockResolvedValueOnce({ active: 1, limit: 1 })
    .mockResolvedValueOnce({ active: 0, limit: 1 });

  const state = await session.startChrome({ engine: "docker:cloakbrowser" });

  expect(querySeats).toHaveBeenCalledTimes(3);
  expect(sleep).toHaveBeenCalledTimes(2);
  expect(runContainer).toHaveBeenCalledTimes(1);
  expect(state.engine).toBe("docker:cloakbrowser");
});

test("docker:cloakbrowser throws a SessionError when no license seat frees within the wait budget", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-timeout");
  vi.stubEnv("CLOAKBROWSER_LICENSE_KEY", "cb_full_key");
  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_SEAT_WAIT_MS", "10000");

  let clock = 0;
  vi.spyOn(cloakbrowserProbes, "now").mockImplementation(() => clock);
  vi.spyOn(cloakbrowserProbes, "jitterMs").mockReturnValue(0);
  vi.spyOn(cloakbrowserProbes, "sleep").mockImplementation(async (ms) => {
    clock += ms;
  });
  vi.spyOn(cloakbrowserProbes, "querySeats").mockResolvedValue({ active: 1, limit: 1 });

  await expect(session.startChrome({ engine: "docker:cloakbrowser" })).rejects.toThrow(
    /session limit reached \(1\/1\)/,
  );
  expect(runContainer).not.toHaveBeenCalled();
});

test("docker:cloakbrowser retries launch when a concurrent start takes the last seat, but not on non-seat failures", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  const runContainer = vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-retry");
  const removeContainer = vi.spyOn(dockerProbes, "removeContainer").mockResolvedValue();
  const startSidecar = vi
    .spyOn(dockerProbes, "startSidecar")
    .mockRejectedValueOnce(new SessionError("CloakBrowser (Docker) did not start"))
    .mockResolvedValueOnce(fakeSidecar());
  vi.stubEnv("CLOAKBROWSER_LICENSE_KEY", "cb_race_key");
  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_SEAT_WAIT_MS", "20000");

  let clock = 0;
  vi.spyOn(cloakbrowserProbes, "now").mockImplementation(() => clock);
  vi.spyOn(cloakbrowserProbes, "jitterMs").mockReturnValue(0);
  vi.spyOn(cloakbrowserProbes, "sleep").mockImplementation(async (ms) => {
    clock += ms;
  });
  const querySeats = vi
    .spyOn(cloakbrowserProbes, "querySeats")
    .mockResolvedValueOnce({ active: 0, limit: 1 }) // beforeStart: free
    .mockResolvedValueOnce({ active: 1, limit: 1 }) // onStartFailure: seat taken by peer
    .mockResolvedValueOnce({ active: 0, limit: 1 }); // freed

  const state = await session.startChrome({ engine: "docker:cloakbrowser" });
  expect(state.engine).toBe("docker:cloakbrowser");
  expect(runContainer).toHaveBeenCalledTimes(2);
  expect(removeContainer).toHaveBeenCalledTimes(1);
  expect(startSidecar).toHaveBeenCalledTimes(2);

  runContainer.mockClear();
  removeContainer.mockClear();
  startSidecar.mockReset().mockRejectedValue(new SessionError("CloakBrowser (Docker) did not start"));
  querySeats.mockReset().mockResolvedValue({ active: 0, limit: 1 });

  await expect(session.startChrome({ engine: "docker:cloakbrowser" })).rejects.toThrow(/did not start/);
  expect(runContainer).toHaveBeenCalledTimes(1);
});

test("docker:cloakbrowser stop performs a graceful docker stop before removing the container", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  vi.spyOn(dockerProbes, "runContainer").mockResolvedValue("container-id-stop-cb");
  vi.spyOn(dockerProbes, "startSidecar").mockResolvedValue(fakeSidecar());
  const order: string[] = [];
  const stopContainer = vi.spyOn(dockerProbes, "stopContainer").mockImplementation(async () => {
    order.push("stop");
  });
  const removeContainer = vi.spyOn(dockerProbes, "removeContainer").mockImplementation(async () => {
    order.push("remove");
  });

  const state = await session.startChrome({ engine: "docker:cloakbrowser" });
  await session.stopChrome(state);

  expect(stopContainer).toHaveBeenCalledWith("/usr/bin/docker", state.container, 12);
  expect(removeContainer).toHaveBeenCalledWith("/usr/bin/docker", state.container);
  expect(order).toEqual(["stop", "remove"]);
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

test("startChrome forwards AbortSignal to docker:cloakbrowser seat wait and sidecar startup", async () => {
  vi.spyOn(dockerProbes, "binary").mockReturnValue("/usr/bin/docker");
  vi.stubEnv("CLOAKBROWSER_LICENSE_KEY", "cb_abort_key");
  vi.stubEnv("WIZ_BROWSER_CLOAKBROWSER_SEAT_WAIT_MS", "20000");

  const controller = new AbortController();
  vi.spyOn(cloakbrowserProbes, "querySeats").mockResolvedValue({ active: 1, limit: 1 });
  vi.spyOn(cloakbrowserProbes, "sleep").mockImplementation(async () => {
    controller.abort();
  });

  await expect(session.startChrome({ engine: "docker:cloakbrowser", signal: controller.signal })).rejects.toThrow(
    /aborted/i,
  );
});
