import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SessionError } from "../core/errors.ts";
import { dockerEngine, dockerProbes, parseDockerArgs, usesHostNetwork } from "./docker.ts";
import { alive, freePort } from "./process.ts";

const SESSION_COUNT_URL = "https://cloakbrowser.dev/api/license/session/count";
const CLOAKBROWSER_IMAGE = "cloakhq/cloakbrowser";
const CLOAKBROWSER_PORT = 9222;
const CLOAKBROWSER_FIXTURE_PORT = 18080;
const CLOAKBROWSER_DEFAULT_DOCKER_ARGS = ["--shm-size=1g", "-v", "webhand-cloakbrowser-cache:/root/.cloakbrowser"];
const GRACEFUL_STOP_SECONDS = 12;
const DEFAULT_SEAT_WAIT_MS = 300_000;
const SEAT_POLL_MS = 5_000;
const START_LOCK_POLL_MS = 500;
const READY_POLL_MS = 250;
const MIN_STARTUP_MS = 60_000;

/** Host probes replaced in unit tests so CloakBrowser seat waiting never hits the network. */
export const cloakbrowserProbes = {
  async querySeats(licenseKey: string): Promise<{ active: number; limit: number } | null> {
    if (process.env.VITEST) return null;
    try {
      const response = await fetch(SESSION_COUNT_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ license_key: licenseKey }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { active?: unknown; limit?: unknown };
      if (typeof body.active !== "number" || typeof body.limit !== "number") return null;
      return { active: body.active, limit: body.limit };
    } catch {
      return null;
    }
  },
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  },
  now(): number {
    return Date.now();
  },
  jitterMs(): number {
    return Math.floor(Math.random() * 1000);
  },
  async waitForReady(url: string, timeoutMs: number): Promise<void> {
    const deadline = cloakbrowserProbes.now() + timeoutMs;
    for (;;) {
      const remaining = Math.ceil(deadline - cloakbrowserProbes.now());
      if (remaining > 0) {
        try {
          const response = await fetch(`${url}/json/version`, {
            signal: AbortSignal.timeout(Math.min(5_000, remaining)),
          });
          if (response.ok) return;
        } catch {
          // Container is still starting up.
        }
      }
      if (cloakbrowserProbes.now() >= deadline) {
        throw new SessionError("CloakBrowser (Docker) did not start");
      }
      await cloakbrowserProbes.sleep(READY_POLL_MS);
    }
  },
  async withStartLock<T>(fn: () => Promise<T>): Promise<T> {
    if (process.env.VITEST) return fn();
    const lockDir = join(homedir(), ".webhand", "state");
    mkdirSync(lockDir, { recursive: true, mode: 0o700 });
    const lockPath = join(lockDir, "cloakbrowser-start.lock");
    const deadline = cloakbrowserProbes.now() + seatWaitMs() + 120_000;
    for (;;) {
      try {
        writeFileSync(lockPath, String(process.pid), { flag: "wx" });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        let ownerAlive = false;
        try {
          const pid = Number.parseInt(readFileSync(lockPath, "utf8").trim(), 10);
          ownerAlive = Number.isInteger(pid) && pid > 0 && alive(pid);
        } catch {
          ownerAlive = false;
        }
        if (!ownerAlive) {
          rmSync(lockPath, { force: true });
          continue;
        }
        if (cloakbrowserProbes.now() >= deadline) {
          throw new SessionError("CloakBrowser (Docker) timed out waiting for another local start to finish");
        }
        await cloakbrowserProbes.sleep(START_LOCK_POLL_MS);
      }
    }
    try {
      return await fn();
    } finally {
      rmSync(lockPath, { force: true });
    }
  },
};

function seatWaitMs(): number {
  const raw = process.env.WEBHAND_CLOAKBROWSER_SEAT_WAIT_MS?.trim();
  if (!raw) return DEFAULT_SEAT_WAIT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : DEFAULT_SEAT_WAIT_MS;
}

/**
 * Waits until a CloakBrowser license seat is available, or throws a SessionError on timeout.
 * Returns `true` if a seat was initially full and subsequently freed; `false` if no wait occurred.
 */
async function waitForAvailableSeat(): Promise<boolean> {
  const key = process.env.CLOAKBROWSER_LICENSE_KEY?.trim();
  const waitMs = seatWaitMs();
  if (!key || waitMs <= 0) return false;

  let seats = await cloakbrowserProbes.querySeats(key);
  if (!seats || seats.active < seats.limit) return false;

  let lastSeats = seats;
  process.stderr.write(
    `CloakBrowser (Docker): session limit reached (${seats.active}/${seats.limit}); waiting up to ${Math.round(waitMs / 1000)}s for a free seat...\n`,
  );

  const deadline = cloakbrowserProbes.now() + waitMs;
  while (cloakbrowserProbes.now() < deadline) {
    const remaining = Math.max(0, deadline - cloakbrowserProbes.now());
    const delay = Math.min(SEAT_POLL_MS + cloakbrowserProbes.jitterMs(), remaining);
    if (delay > 0) await cloakbrowserProbes.sleep(delay);
    seats = await cloakbrowserProbes.querySeats(key);
    if (seats) {
      lastSeats = seats;
      if (seats.active < seats.limit) return true;
    }
  }

  throw new SessionError(
    `CloakBrowser (Docker) session limit reached (${lastSeats.active}/${lastSeats.limit}); no seat freed within ${Math.round(waitMs / 1000)}s`,
  );
}

export interface FixtureDir {
  hostPath: string;
  mountPath: string;
}

export interface CloakBrowserHandle {
  url: string;
  container: string;
  fixtureBaseUrl?: string;
  stop(): Promise<void>;
}

/**
 * Starts a disposable CloakBrowser container in the caller's process (keeping `CLOAKBROWSER_LICENSE_KEY` out of child
 * agent environments) and returns its loopback CDP URL plus a graceful `stop()` handle.
 */
export async function startCloakBrowserContainer(options?: {
  startupMs?: number;
  fixtureDirs?: FixtureDir[];
}): Promise<CloakBrowserHandle> {
  const startupMs = options?.startupMs ?? Math.max(Number(process.env.WEBHAND_STARTUP_MS) || 0, MIN_STARTUP_MS);
  const fixtureDirs = options?.fixtureDirs ?? [];
  const dockerBin = dockerProbes.binary();
  if (!dockerBin) throw new SessionError("docker was not found on PATH");

  const image = process.env.WEBHAND_CLOAKBROWSER_IMAGE?.trim() || CLOAKBROWSER_IMAGE;
  const extraArgs = parseDockerArgs(process.env.WEBHAND_CLOAKBROWSER_ARGS);
  const passEnvArgs = process.env.CLOAKBROWSER_LICENSE_KEY?.trim() ? ["-e", "CLOAKBROWSER_LICENSE_KEY"] : [];
  const useUserHostNetwork = usesHostNetwork(extraArgs);
  const fixtureMountArgs = fixtureDirs.flatMap(({ hostPath, mountPath }) => [
    "-v",
    `${hostPath}:/srv/webhand/${mountPath}:ro`,
  ]);
  const containerCommand =
    fixtureDirs.length > 0
      ? [
          "sh",
          "-c",
          `python -m http.server --bind 127.0.0.1 ${CLOAKBROWSER_FIXTURE_PORT} --directory /srv/webhand >/dev/null 2>&1 & exec cloakserve`,
        ]
      : ["cloakserve"];
  const fixtureBaseUrl = fixtureDirs.length > 0 ? `http://127.0.0.1:${CLOAKBROWSER_FIXTURE_PORT}` : undefined;

  return cloakbrowserProbes.withStartLock(async () => {
    await waitForAvailableSeat();
    for (;;) {
      const hostPort = await freePort();
      const container = `webhand-cloakbrowser-${randomBytes(4).toString("hex")}`;
      const networkArgs = useUserHostNetwork ? [] : ["-p", `127.0.0.1:${hostPort}:${CLOAKBROWSER_PORT}`];
      const endpointPort = useUserHostNetwork ? CLOAKBROWSER_PORT : hostPort;
      const runArgs = [
        "run",
        "-d",
        "--rm",
        "--name",
        container,
        ...networkArgs,
        ...CLOAKBROWSER_DEFAULT_DOCKER_ARGS,
        ...fixtureMountArgs,
        ...passEnvArgs,
        ...extraArgs,
        image,
        ...containerCommand,
      ];
      await dockerProbes.runContainer(dockerBin, runArgs, Math.max(startupMs, 60_000));
      const url = `http://127.0.0.1:${endpointPort}`;
      try {
        await cloakbrowserProbes.waitForReady(url, startupMs);
      } catch (error) {
        await dockerProbes.removeContainer(dockerBin, container);
        if (await waitForAvailableSeat()) continue;
        throw error;
      }
      return {
        url,
        container,
        ...(fixtureBaseUrl ? { fixtureBaseUrl } : {}),
        async stop(): Promise<void> {
          await dockerProbes.stopContainer(dockerBin, container, GRACEFUL_STOP_SECONDS);
          await dockerProbes.removeContainer(dockerBin, container);
        },
      };
    }
  });
}

/** CloakBrowser running in Docker (`cloakhq/cloakbrowser cloakserve`) over CDP on port 9222. */
export const cloakbrowser = dockerEngine({
  id: "docker:cloakbrowser",
  label: "CloakBrowser (Docker)",
  image: CLOAKBROWSER_IMAGE,
  containerPort: CLOAKBROWSER_PORT,
  command: ["cloakserve"],
  gracefulStopSeconds: GRACEFUL_STOP_SECONDS,
  minStartupMs: MIN_STARTUP_MS,
  wrapStart: (fn) => cloakbrowserProbes.withStartLock(fn),
  beforeStart: async () => {
    await waitForAvailableSeat();
  },
  onStartFailure: async () => waitForAvailableSeat(),
  defaultDockerArgs: CLOAKBROWSER_DEFAULT_DOCKER_ARGS,
  passEnv: ["CLOAKBROWSER_LICENSE_KEY"],
  endpoint: (port) => `http://127.0.0.1:${port}`,
  env: {
    urls: ["WEBHAND_CLOAKBROWSER_URL"],
    image: "WEBHAND_CLOAKBROWSER_IMAGE",
    args: "WEBHAND_CLOAKBROWSER_ARGS",
  },
});
