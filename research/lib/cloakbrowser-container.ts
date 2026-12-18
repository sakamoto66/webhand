/** A CloakBrowser container that research/batch holds itself, outside any wiz-browser session. */

import { randomBytes } from "node:crypto";
import { SessionError } from "../../src/core/errors.ts";
import {
  CLOAKBROWSER_DEFAULT_DOCKER_ARGS,
  CLOAKBROWSER_IMAGE,
  CLOAKBROWSER_PORT,
  cloakbrowserProbes,
  GRACEFUL_STOP_SECONDS,
  MIN_STARTUP_MS,
  waitForAvailableSeat,
} from "../../src/engines/cloakbrowser.ts";
import { dockerProbes, parseDockerArgs, usesHostNetwork } from "../../src/engines/docker.ts";
import { freePort } from "../../src/engines/process.ts";

const CLOAKBROWSER_FIXTURE_PORT = 18080;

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
  const startupMs = options?.startupMs ?? Math.max(Number(process.env.WIZ_BROWSER_STARTUP_MS) || 0, MIN_STARTUP_MS);
  const fixtureDirs = options?.fixtureDirs ?? [];
  const dockerBin = dockerProbes.binary();
  if (!dockerBin) throw new SessionError("docker was not found on PATH");

  const image = process.env.WIZ_BROWSER_CLOAKBROWSER_IMAGE?.trim() || CLOAKBROWSER_IMAGE;
  const extraArgs = parseDockerArgs(process.env.WIZ_BROWSER_CLOAKBROWSER_ARGS);
  const passEnvArgs = process.env.CLOAKBROWSER_LICENSE_KEY?.trim() ? ["-e", "CLOAKBROWSER_LICENSE_KEY"] : [];
  const useUserHostNetwork = usesHostNetwork(extraArgs);
  const fixtureMountArgs = fixtureDirs.flatMap(({ hostPath, mountPath }) => [
    "-v",
    `${hostPath}:/srv/wiz-browser/${mountPath}:ro`,
  ]);
  const containerCommand =
    fixtureDirs.length > 0
      ? [
          "sh",
          "-c",
          `python -m http.server --bind 127.0.0.1 ${CLOAKBROWSER_FIXTURE_PORT} --directory /srv/wiz-browser >/dev/null 2>&1 & exec cloakserve`,
        ]
      : ["cloakserve"];
  const fixtureBaseUrl = fixtureDirs.length > 0 ? `http://127.0.0.1:${CLOAKBROWSER_FIXTURE_PORT}` : undefined;

  return cloakbrowserProbes.withStartLock(async () => {
    await waitForAvailableSeat();
    for (;;) {
      const hostPort = await freePort();
      const container = `wiz-browser-cloakbrowser-${randomBytes(4).toString("hex")}`;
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
