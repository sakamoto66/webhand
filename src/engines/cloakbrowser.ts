import { dockerEngine } from "./docker.ts";

/** CloakBrowser running in Docker (`cloakhq/cloakbrowser cloakserve`) over CDP on port 9222. */
export const cloakbrowser = dockerEngine({
  id: "cloakbrowser",
  label: "CloakBrowser (Docker)",
  image: "cloakhq/cloakbrowser",
  containerPort: 9222,
  command: ["cloakserve"],
  hostNetworkArgs: () => ["--network", "host"],
  hostNetworkCommand: (port) => ["cloakserve", `--port=${port}`],
  defaultDockerArgs: ["--shm-size=1g"],
  passEnv: ["CLOAKBROWSER_LICENSE_KEY"],
  endpoint: (port) => `http://127.0.0.1:${port}`,
  env: {
    urls: ["WEBHAND_CLOAKBROWSER_URL"],
    image: "WEBHAND_CLOAKBROWSER_IMAGE",
    args: "WEBHAND_CLOAKBROWSER_ARGS",
  },
});
