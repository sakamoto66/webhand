/**
 * Docker-backed CDP browser engine factory and generic `docker` engine.
 * Supports both managed per-session containers (`docker run -d --rm` / `docker rm -f`)
 * and attaching to an already-running container via an environment variable URL.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { DEFAULT_VIEWPORT } from "../browser/index.ts";
import { SessionError } from "../core/errors.ts";
import { quote } from "../core/format.ts";
import { RemoteBrowser } from "../ipc/remote.ts";
import { resolveSidecarScript, startSidecar } from "../ipc/sidecar.ts";
import type { State } from "../storage/session.ts";
import { stopLocal } from "./chrome.ts";
import { freePort, which } from "./process.ts";
import { type Engine, rejectAllowedDomains, rejectWindowAndProfile, type StartOptions } from "./types.ts";

const VALID_CDP_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:"]);

function runDockerCommand(binary: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { timeout: timeoutMs }, (error, stdout, stderr) => {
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
  async runContainer(binary: string, args: string[], timeoutMs: number): Promise<string> {
    try {
      return await runDockerCommand(binary, args, timeoutMs);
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

/** Splits shell-style whitespace-delimited arguments with basic single/double quote support. */
export function parseDockerArgs(raw: string | undefined): string[] {
  const input = raw?.trim();
  if (!input) return [];
  const tokens: string[] = [];
  let current = "";
  let quoteChar: "'" | '"' | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoteChar) {
      if (ch === quoteChar) {
        quoteChar = null;
      } else {
        current += ch;
      }
    } else if (ch === "'" || ch === '"') {
      quoteChar = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (quoteChar) throw new SessionError(`Unterminated quote in Docker arguments: ${quote(input)}`);
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function validateEndpointUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SessionError(`${label} expected a valid CDP URL (http/https/ws/wss), got ${quote(raw)}`);
  }
  if (!VALID_CDP_PROTOCOLS.has(parsed.protocol)) {
    throw new SessionError(`${label} expected an http/https/ws/wss CDP URL, got ${quote(raw)}`);
  }
  return parsed.toString();
}

function resolvePort(raw: string | undefined, fallback: number, envName?: string): number {
  if (!raw?.trim()) return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new SessionError(`${envName ?? "Docker port"} must be a TCP port (1-65535), got ${quote(raw)}`);
  }
  const port = Number.parseInt(raw.trim(), 10);
  if (port < 1 || port > 65535) {
    throw new SessionError(`${envName ?? "Docker port"} must be between 1 and 65535, got ${quote(raw)}`);
  }
  return port;
}

export interface DockerEngineSpec {
  id: string;
  label: string;
  image: string | null;
  containerPort: number;
  command?: string[];
  defaultDockerArgs?: string[];
  /** On Linux, used instead of `-p` so the container can reach host loopback services safely on 127.0.0.1. */
  hostNetworkArgs?: (hostPort: number) => string[];
  /** On Linux with hostNetworkArgs, overrides `command` so the container listens on the chosen hostPort. */
  hostNetworkCommand?: (hostPort: number) => string[];
  /** Seconds to wait for graceful `docker stop` before `docker rm -f` (e.g. so CloakBrowser releases its license seat). */
  gracefulStopSeconds?: number;
  /** Minimum startup timeout in ms for managed containers (e.g. cold binary download on first launch). */
  minStartupMs?: number;
  /** Optional wrapper around managed container startup (e.g. a host-local mutex to serialize cold downloads and seat acquisition). */
  wrapStart?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Optional hook called before starting a managed container (e.g. to wait for a license seat). */
  beforeStart?: () => Promise<void>;
  /** Optional hook called when a managed container fails to attach; returns true to retry starting. */
  onStartFailure?: (error: unknown) => Promise<boolean>;
  passEnv?: string[];
  endpoint: (hostPort: number) => string;
  compat?: boolean;
  dedupeTargets?: boolean;
  guardsDocuments?: boolean;
  env: {
    urls: string[];
    image?: string;
    args?: string;
    port?: string;
    command?: string;
  };
}

function hasNetworkFlag(args: string[]): boolean {
  return args.some((a) => a === "--network" || a === "--net" || a.startsWith("--network=") || a.startsWith("--net="));
}

function usesHostNetwork(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--network=host" || a === "--net=host") return true;
    if ((a === "--network" || a === "--net") && args[i + 1] === "host") return true;
  }
  return false;
}

export function dockerEngine(spec: DockerEngineSpec): Engine {
  return {
    id: spec.id,
    label: spec.label,
    compat: spec.compat ?? false,
    dedupeTargets: spec.dedupeTargets ?? false,
    capabilities: {
      localFiles: false,
      har: false,
      explore: false,
      allowedDomains: spec.guardsDocuments ?? false,
    },
    async start(options: StartOptions): Promise<State> {
      rejectWindowAndProfile(spec.label, options);
      const viewport = options.viewport ?? DEFAULT_VIEWPORT;

      let externalUrl: string | null = null;
      for (const envName of spec.env.urls) {
        const value = process.env[envName]?.trim();
        if (value) {
          externalUrl = validateEndpointUrl(value, spec.label);
          break;
        }
      }

      if (externalUrl) {
        const sidecar = await dockerProbes.startSidecar({
          script: resolveSidecarScript(import.meta.url, "../ipc/daemon"),
          args: (socket) => [
            socket,
            spec.id,
            "--endpoint",
            externalUrl,
            String(viewport.width),
            String(viewport.height),
            String(options.startupMs),
          ],
          tmpPrefix: "webhand-",
          socketName: "rpc.sock",
          startupMs: options.startupMs,
          failureMessage: `${spec.label} did not start`,
        });
        return {
          pid: sidecar.pid,
          profile: sidecar.dir,
          saved_profile: null,
          chrome: "linux",
          engine: spec.id,
          headed: false,
          viewport: { width: viewport.width, height: viewport.height },
          socket: sidecar.socket,
        };
      }

      const dockerBin = dockerProbes.binary();
      if (!dockerBin) throw new SessionError("docker was not found on PATH");

      const imageOverride = spec.env.image ? process.env[spec.env.image]?.trim() : "";
      const image = imageOverride || spec.image;
      if (!image) {
        const imageVar = spec.env.image ?? "WEBHAND_DOCKER_IMAGE";
        const urlVar = spec.env.urls[0] ?? "WEBHAND_DOCKER_URL";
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
        if (spec.beforeStart) await spec.beforeStart();

        for (;;) {
          const hostPort = await freePort();
          const container = `webhand-${spec.id}-${randomBytes(4).toString("hex")}`;
          const commandArgs = commandOverride
            ? parseDockerArgs(commandOverride)
            : hostArgsFn && spec.hostNetworkCommand
              ? spec.hostNetworkCommand(hostPort)
              : (spec.command ?? []);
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

          await dockerProbes.runContainer(dockerBin, runArgs, Math.max(startupMs, 60_000));

          const cdpUrl = spec.endpoint(endpointPort);
          try {
            const sidecar = await dockerProbes.startSidecar({
              script: resolveSidecarScript(import.meta.url, "../ipc/daemon"),
              args: (socket) => [
                socket,
                spec.id,
                "--endpoint",
                cdpUrl,
                String(viewport.width),
                String(viewport.height),
                String(startupMs),
              ],
              tmpPrefix: "webhand-",
              socketName: "rpc.sock",
              startupMs,
              failureMessage: `${spec.label} did not start`,
            });

            return {
              pid: sidecar.pid,
              profile: sidecar.dir,
              saved_profile: null,
              chrome: "linux",
              engine: spec.id,
              headed: false,
              viewport: { width: viewport.width, height: viewport.height },
              socket: sidecar.socket,
              container,
            };
          } catch (error) {
            await dockerProbes.removeContainer(dockerBin, container);
            if (spec.onStartFailure && (await spec.onStartFailure(error))) continue;
            throw error;
          }
        }
      };

      return spec.wrapStart ? spec.wrapStart(launch) : launch();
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
    async attach(state, url, view) {
      if (!spec.guardsDocuments) rejectAllowedDomains(spec.label, state);
      const remote = await RemoteBrowser.connect(state.socket, view ?? null);
      try {
        if (state.allowed_domains?.length) await remote.guardDocuments(state.allowed_domains);
        if (url) await remote.goto(url);
      } catch (error) {
        await remote.close();
        throw error;
      }
      return remote;
    },
  };
}

/** Generic Docker CDP engine configured via WEBHAND_DOCKER_* (or WEBHAND_CDP_URL). */
export const docker = dockerEngine({
  id: "docker",
  label: "Docker",
  image: null,
  containerPort: 9222,
  command: [],
  endpoint(hostPort) {
    const path = process.env.WEBHAND_DOCKER_CDP_PATH?.trim();
    if (!path) return `http://127.0.0.1:${hostPort}`;
    const normalized = path.startsWith("/") ? path : `/${path}`;
    return `ws://127.0.0.1:${hostPort}${normalized}`;
  },
  env: {
    urls: ["WEBHAND_DOCKER_URL", "WEBHAND_CDP_URL"],
    image: "WEBHAND_DOCKER_IMAGE",
    args: "WEBHAND_DOCKER_ARGS",
    port: "WEBHAND_DOCKER_PORT",
    command: "WEBHAND_DOCKER_CMD",
  },
});
