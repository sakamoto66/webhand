/**
 * Docker-backed CDP browser engine factory and generic `docker` engine.
 * Supports both managed per-session containers (`docker run -d --rm` / `docker rm -f`)
 * and attaching to an already-running container via an environment variable URL.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { DEFAULT_VIEWPORT } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import { startSidecar } from "../ipc/sidecar.ts";
import type { State } from "../storage/state.ts";
import { attachDaemon, startDaemonSession } from "./daemon-session.ts";
import { hasNetworkFlag, parseDockerArgs, resolvePort, usesHostNetwork, validateEndpointUrl } from "./docker-args.ts";
import { freePort, stopLocal, which } from "./process.ts";
import { type Engine, rejectWindowAndProfile, type StartOptions } from "./types.ts";

export { parseDockerArgs, usesHostNetwork };

function runDockerCommand(binary: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { timeout: timeoutMs, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
      if (error) {
        const detail = stderr.trim() || error.message;
        reject(new Error(detail));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

/** Host probes replaced in unit tests so Docker engine tests never invoke the real Docker daemon. */
export const dockerProbes = {
  binary(): string | null {
    return which("docker");
  },
  async runContainer(binary: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
    try {
      return await runDockerCommand(binary, args, timeoutMs, signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SessionError(`Docker container failed to start: ${message}`);
    }
  },
  async stopContainer(binary: string, name: string, timeoutSeconds: number): Promise<void> {
    try {
      await runDockerCommand(binary, ["stop", "-t", String(timeoutSeconds), name], (timeoutSeconds + 10) * 1000);
    } catch {
      // Container may already be gone (--rm) or stopped externally.
    }
  },
  async removeContainer(binary: string, name: string): Promise<void> {
    try {
      await runDockerCommand(binary, ["rm", "-f", name], 10_000);
    } catch {
      // Container may already be gone (--rm) or stopped externally.
    }
  },
  startSidecar,
};

export interface DockerEngineSpec {
  id: string;
  label: string;
  image: string | null;
  containerPort: number;
  command?: string[];
  defaultDockerArgs?: string[];
  /** On Linux, used instead of `-p` so the container can reach host loopback services safely on 127.0.0.1. */
  hostNetworkArgs?: (hostPort: number) => string[];
  /** Seconds to wait for graceful `docker stop` before `docker rm -f` (e.g. so CloakBrowser releases its license seat). */
  gracefulStopSeconds?: number;
  /** Minimum startup timeout in ms for managed containers (e.g. cold binary download on first launch). */
  minStartupMs?: number;
  /** Optional wrapper around managed container startup (e.g. a host-local mutex to serialize cold downloads and seat acquisition). */
  wrapStart?: <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  /** Optional hook called before starting a managed container (e.g. to wait for a license seat). */
  beforeStart?: (signal?: AbortSignal) => Promise<void>;
  /** Optional hook called when a managed container fails to attach; returns true to retry starting. */
  onStartFailure?: (error: unknown, signal?: AbortSignal) => Promise<boolean>;
  passEnv?: string[];
  endpoint: (hostPort: number) => string;
  dedupeTargets?: boolean;
  env: {
    urls: string[];
    image?: string;
    args?: string;
    port?: string;
    command?: string;
  };
}

export function dockerEngine(spec: DockerEngineSpec): Engine {
  return {
    id: spec.id,
    label: spec.label,
    dedupeTargets: spec.dedupeTargets ?? false,
    capabilities: {
      localFiles: false,
      har: false,
      explore: false,
      allowedDomains: false,
    },
    async start(options: StartOptions): Promise<State> {
      rejectWindowAndProfile(spec.label, options);
      if (options.signal?.aborted) throw new SessionError(`${spec.label} startup aborted`);
      const viewport = options.viewport ?? DEFAULT_VIEWPORT;

      let externalUrl: string | null = null;
      for (const envName of spec.env.urls) {
        const value = process.env[envName]?.trim();
        if (value) {
          externalUrl = validateEndpointUrl(value, spec.label);
          break;
        }
      }

      /** The session of a daemon connected to this CDP endpoint. */
      const connect = (url: string, startupMs: number): Promise<State> =>
        startDaemonSession({
          engine: spec.id,
          label: spec.label,
          target: ["--endpoint", url],
          viewport,
          startupMs,
          passStartupMs: true,
          start: dockerProbes.startSidecar,
          signal: options.signal,
        });

      if (externalUrl) return connect(externalUrl, options.startupMs);

      const dockerBin = dockerProbes.binary();
      if (!dockerBin) throw new SessionError("docker was not found on PATH");

      const imageOverride = spec.env.image ? process.env[spec.env.image]?.trim() : "";
      const image = imageOverride || spec.image;
      if (!image) {
        const imageVar = spec.env.image ?? "WIZ_BROWSER_DOCKER_IMAGE";
        const urlVar = spec.env.urls[0] ?? "WIZ_BROWSER_DOCKER_URL";
        throw new SessionError(`${spec.label} requires ${imageVar} (or ${urlVar} for a running container)`);
      }

      const containerPort = resolvePort(
        spec.env.port ? process.env[spec.env.port] : undefined,
        spec.containerPort,
        spec.env.port,
      );
      const commandOverride = spec.env.command ? process.env[spec.env.command]?.trim() : "";
      const extraArgs = spec.env.args ? parseDockerArgs(process.env[spec.env.args]) : [];
      const passEnvArgs: string[] = [];
      for (const name of spec.passEnv ?? []) {
        if (process.env[name]?.trim()) {
          // Pass only the variable name so the secret value never appears in CLI args or session state.
          passEnvArgs.push("-e", name);
        }
      }

      const startupMs = Math.max(options.startupMs, spec.minStartupMs ?? 0);
      const hostArgsFn = process.platform === "linux" && !hasNetworkFlag(extraArgs) ? spec.hostNetworkArgs : undefined;
      const useUserHostNetwork = !hostArgsFn && usesHostNetwork(extraArgs);

      const launch = async (): Promise<State> => {
        if (options.signal?.aborted) throw new SessionError(`${spec.label} startup aborted`);
        if (spec.beforeStart) await spec.beforeStart(options.signal);

        for (;;) {
          if (options.signal?.aborted) throw new SessionError(`${spec.label} startup aborted`);
          const hostPort = await freePort();
          if (options.signal?.aborted) throw new SessionError(`${spec.label} startup aborted`);
          const safeId = spec.id.replace(/[^a-zA-Z0-9_.-]/g, "-");
          const container = `wiz-browser-${safeId}-${randomBytes(4).toString("hex")}`;
          const commandArgs = commandOverride ? parseDockerArgs(commandOverride) : (spec.command ?? []);
          const networkArgs = hostArgsFn
            ? hostArgsFn(hostPort)
            : useUserHostNetwork
              ? []
              : ["-p", `127.0.0.1:${hostPort}:${containerPort}`];
          const endpointPort = useUserHostNetwork ? containerPort : hostPort;
          const runArgs = [
            "run",
            "-d",
            "--rm",
            "--name",
            container,
            ...networkArgs,
            ...(spec.defaultDockerArgs ?? []),
            ...passEnvArgs,
            ...extraArgs,
            image,
            ...commandArgs,
          ];

          await dockerProbes.runContainer(dockerBin, runArgs, Math.max(startupMs, 60_000), options.signal);

          const cdpUrl = spec.endpoint(endpointPort);
          try {
            if (options.signal?.aborted) throw new SessionError(`${spec.label} startup aborted`);
            return { ...(await connect(cdpUrl, startupMs)), container };
          } catch (error) {
            await dockerProbes.removeContainer(dockerBin, container);
            if (options.signal?.aborted) throw new SessionError(`${spec.label} startup aborted`);
            if (spec.onStartFailure && (await spec.onStartFailure(error, options.signal))) continue;
            throw error;
          }
        }
      };

      return spec.wrapStart ? spec.wrapStart(launch, options.signal) : launch();
    },
    async stop(state: State): Promise<void> {
      await stopLocal(state);
      if (typeof state.container === "string" && state.container) {
        const dockerBin = dockerProbes.binary();
        if (dockerBin) {
          if (spec.gracefulStopSeconds) {
            await dockerProbes.stopContainer(dockerBin, state.container, spec.gracefulStopSeconds);
          }
          await dockerProbes.removeContainer(dockerBin, state.container);
        }
      }
    },
    attach: (state, url, view) => attachDaemon(state, url, view),
  };
}

/** Generic Docker CDP engine configured via WIZ_BROWSER_DOCKER_* (or WIZ_BROWSER_CDP_URL). */
export const docker = dockerEngine({
  id: "docker",
  label: "Docker",
  image: null,
  containerPort: 9222,
  command: [],
  endpoint(hostPort) {
    const path = process.env.WIZ_BROWSER_DOCKER_CDP_PATH?.trim();
    if (!path) return `http://127.0.0.1:${hostPort}`;
    const normalized = path.startsWith("/") ? path : `/${path}`;
    return `ws://127.0.0.1:${hostPort}${normalized}`;
  },
  env: {
    urls: ["WIZ_BROWSER_DOCKER_URL", "WIZ_BROWSER_CDP_URL"],
    image: "WIZ_BROWSER_DOCKER_IMAGE",
    args: "WIZ_BROWSER_DOCKER_ARGS",
    port: "WIZ_BROWSER_DOCKER_PORT",
    command: "WIZ_BROWSER_DOCKER_CMD",
  },
});
