import { SessionError } from "../core/errors.ts";
import { dockerEngine } from "./docker.ts";

const SESSION_COUNT_URL = "https://cloakbrowser.dev/api/license/session/count";
const DEFAULT_SEAT_WAIT_MS = 300_000;
const SEAT_POLL_MS = 5_000;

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

/** CloakBrowser running in Docker (`cloakhq/cloakbrowser cloakserve`) over CDP on port 9222. */
export const cloakbrowser = dockerEngine({
  id: "cloakbrowser",
  label: "CloakBrowser (Docker)",
  image: "cloakhq/cloakbrowser",
  containerPort: 9222,
  command: ["cloakserve"],
  hostNetworkArgs: () => ["--network", "host"],
  hostNetworkCommand: (port) => ["cloakserve", `--port=${port}`],
  gracefulStopSeconds: 12,
  beforeStart: async () => {
    await waitForAvailableSeat();
  },
  onStartFailure: async () => waitForAvailableSeat(),
  defaultDockerArgs: ["--shm-size=1g"],
  passEnv: ["CLOAKBROWSER_LICENSE_KEY"],
  endpoint: (port) => `http://127.0.0.1:${port}`,
  env: {
    urls: ["WEBHAND_CLOAKBROWSER_URL"],
    image: "WEBHAND_CLOAKBROWSER_IMAGE",
    args: "WEBHAND_CLOAKBROWSER_ARGS",
  },
});
