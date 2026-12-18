import { dockerEngine } from "./docker.ts";

/** Kitesurf running locally in Docker (`ghcr.io/cloudflare/kitesurf`) over CDP WebSocket on port 8787. */
export const kitesurfDocker = dockerEngine({
  id: "docker:kitesurf",
  label: "Kitesurf (Docker)",
  image: "ghcr.io/cloudflare/kitesurf",
  containerPort: 8787,
  command: [],
  hostNetworkArgs: (port) => ["--network", "host", "-e", "KITESURF_HOST=127.0.0.1", "-e", `KITESURF_PORT=${port}`],
  dedupeTargets: true,
  endpoint: (port) => `ws://127.0.0.1:${port}/devtools/browser`,
  env: {
    urls: ["WIZ_BROWSER_KITESURF_DOCKER_URL"],
    image: "WIZ_BROWSER_KITESURF_DOCKER_IMAGE",
    args: "WIZ_BROWSER_KITESURF_DOCKER_ARGS",
  },
});
