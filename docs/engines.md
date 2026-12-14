# Browser engines (`--engine`)

日本語版は [docs/engines.ja.md](engines.ja.md) を参照してください。

`--engine` chooses which browser runs the session (default: `WEBHAND_ENGINE`, else `auto`).
When `--engine` is `auto`, webhand uses `headless-shell` if it is installed and the run needs no window (`--headed`) and no saved profile (`--profile NAME`); otherwise it uses Linux `chrome`.
All other engines—including `chrome:windows`—are chosen explicitly by `--engine` or `WEBHAND_ENGINE`.

---

## Comparison

| Engine | Runs where | Window (`--headed`), `[person]`, `playbook record`, `--profile` | Real layout & screenshots | Multiple tabs | Page stays between commands | `--auth` | `allow_domains` / `domains` | `--file`, `--download-dir`, `--har`, `--mode explore` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `chrome` | Local Linux (`google-chrome`) | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| `chrome:windows` | WSL Windows (`chrome.exe`) | Yes | Yes | Yes | Yes | Yes | Yes | Yes (`--file` / `--har` only; no `--download-dir` / `--mode explore`) |
| `headless-shell` | Local (`chrome-headless-shell`) | No | Yes | Yes | Yes | Yes | Yes | Yes |
| `lightpanda` | Local daemon (`lightpanda serve`) | No | No (simulated) | No | Via daemon | Yes | Yes | No |
| `obscura` | Local daemon (`obscura serve`) | No | Yes | In practice 1 | Via daemon | Yes | No | No |
| `cloudflare:chrome` | Cloudflare Browser Run | No | Yes (Chromium) | Yes | 20 min idle limit | Yes | No | No |
| `cloudflare:kitesurf` | Cloudflare Browser Run (Kitesurf) | No | Non-Chromium | Unreliable | 60 s idle limit | Yes | No | No |
| `docker:cloakbrowser` | Local Docker (`cloakhq/cloakbrowser`) | No | Yes (Chromium) | Yes | Via daemon | Yes | No | No |
| `docker:kitesurf` | Local Docker (`ghcr.io/cloudflare/kitesurf`) | No | Non-Chromium | Limited | Via daemon | Yes | No | No |
| `docker` | Local Docker (any CDP image) | No | Depends on image | Depends on image | Via daemon | Yes | No | No |

---

## Local Chrome & Headless shell

- **`chrome`**: Local Linux Google Chrome (`google-chrome`). Supports visible windows (`--headed`), `[person]` steps, `playbook record`, saved profiles (`--profile NAME`), `--download-dir`, and `--mode explore`.
- **`chrome:windows`**: Windows `chrome.exe` launched from WSL with mirrored networking. Supports visible windows (`--headed`), `[person]` steps, `playbook record`, and saved profiles (`--profile NAME`), but not `--download-dir` or `--mode explore`. See [Reference — Chrome and WSL](reference.md#using-windows-chrome-from-wsl).
- **`headless-shell`**: Windowless Chromium build (`chrome-headless-shell`), roughly half the memory of `chrome --headless=new` (~240–260 MB vs ~350–470 MB). Discovered from Playwright's cache (`~/.cache/ms-playwright` / `PLAYWRIGHT_BROWSERS_PATH`), `WEBHAND_HEADLESS_SHELL`, or `PATH`. See [Reference — Headless shell](reference.md#headless-shell).

---

## Local served engines (Lightpanda & Obscura)

Both drop pages when a CDP connection closes, so webhand runs a small daemon (`src/ipc/daemon.ts`) over an owner-only unix socket to hold one CDP connection and page for the session.

- **`lightpanda`**: [Lightpanda](https://lightpanda.io) (`lightpanda` on `PATH`). Enforces `allow_domains` / Playbook `allowed_domains`; simulated layout; no `file:` URLs; single tab only (`window_ignored` logged on `target="_blank"` / `window.open`). See [Reference — Lightpanda](reference.md#lightpanda).
- **`obscura`**: [Obscura](https://github.com/h4ckf0r0day/obscura) (`WEBHAND_OBSCURA` or `PATH`). Real layout and screenshots; set `WEBHAND_OBSCURA_ALLOW_PRIVATE=1` only for local/private test pages. Refuses `allow_domains` / Playbook `allowed_domains`. Uses `compat` helpers (`src/browser/scripts/compat.ts`). See [Reference — Obscura](reference.md#obscura).

---

## Cloudflare Browser Run (`cloudflare:chrome` & `cloudflare:kitesurf`)

Runs remotely on [Cloudflare Browser Run](https://developers.cloudflare.com/browser-run/) via CDP with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (never saved to session state). Pages opened (and `--auth` logins) are sent to Cloudflare.

- **`cloudflare:chrome`**: Remote headless Chromium with `keep_alive=1200000` (20 minutes).
- **`cloudflare:kitesurf`**: Cloudflare's stateless agent browser (beta, non-Chromium) on the cloud API. No `keep_alive` (60-second idle limit). Both refuse `allow_domains` / Playbook `allowed_domains`. See [Reference — Browser Run](reference.md#browser-run).

---

## Docker engines (`docker:cloakbrowser`, `docker:kitesurf`, `docker`)

Docker-backed CDP engines run headless inside a local container and keep one CDP session open for the duration of the run through `src/ipc/daemon.ts`.

### Two connection modes

1. **Managed mode (default)**: `webhand do` spawns a per-session container (`docker run -d --rm --name webhand-<engine>-<hex>`) bound only to `127.0.0.1` on an ephemeral free port, attaches the daemon, and removes the container (`docker rm -f`) on `session close` (or `--close`) or if startup fails.
   - On Linux, `docker:kitesurf` runs with `--network host -e KITESURF_HOST=127.0.0.1 -e KITESURF_PORT=<port>` so the container binds `127.0.0.1` only while still being able to reach localhost test/dev servers on the host (unless `--network` / `--net` is overridden via `WEBHAND_KITESURF_DOCKER_ARGS`).
2. **External container mode**: When a `WEBHAND_*_URL` (or `WEBHAND_CDP_URL` for `docker`) environment variable is set (`http://`, `https://`, `ws://`, or `wss://`), `webhand` skips `docker run` and `docker rm -f` and attaches directly to your already-running container.

### Engine presets

- **`docker:cloakbrowser`**: [CloakBrowser](https://github.com/CloakHQ/cloakbrowser) (`cloakhq/cloakbrowser cloakserve`, container port `9222`, `--shm-size=1g`). If `CLOAKBROWSER_LICENSE_KEY` is set in the host environment, `-e CLOAKBROWSER_LICENSE_KEY` is forwarded to the container without writing the secret value into command arguments or session state.
- **`docker:kitesurf`**: [Kitesurf](https://github.com/cloudflare/kitesurf) (`ghcr.io/cloudflare/kitesurf`, port `8787`, `ws://127.0.0.1:<port>/devtools/browser`). Uses a lightweight localhost WebSocket relay (`src/ipc/cdp-relay.ts`) to deduplicate `Target.attachedToTarget` events emitted on `Target.attachToTarget`. Note: Kitesurf currently does not expose cross-origin/sub-frame iframe contents (`frame_checkout` etc.).
- **`docker`**: Generic CDP engine for any container image that exposes a CDP endpoint (`WEBHAND_DOCKER_IMAGE` in managed mode, or `WEBHAND_DOCKER_URL` / `WEBHAND_CDP_URL`).

### Environment variables

| Engine | External CDP URL | Image override | Extra `docker run` args | Other |
| --- | --- | --- | --- | --- |
| `docker:cloakbrowser` | `WEBHAND_CLOAKBROWSER_URL` | `WEBHAND_CLOAKBROWSER_IMAGE` | `WEBHAND_CLOAKBROWSER_ARGS` | `CLOAKBROWSER_LICENSE_KEY` (forwarded if set), `WEBHAND_CLOAKBROWSER_SEAT_WAIT_MS` (default `300000`) |
| `docker:kitesurf` | `WEBHAND_KITESURF_DOCKER_URL` | `WEBHAND_KITESURF_DOCKER_IMAGE` | `WEBHAND_KITESURF_DOCKER_ARGS` | — |
| `docker` | `WEBHAND_DOCKER_URL` / `WEBHAND_CDP_URL` | `WEBHAND_DOCKER_IMAGE` (required in managed mode) | `WEBHAND_DOCKER_ARGS` | `WEBHAND_DOCKER_PORT` (default `9222`), `WEBHAND_DOCKER_CMD`, `WEBHAND_DOCKER_CDP_PATH` |

### Examples

```bash
# Managed per-session container
webhand do --engine docker:kitesurf --goal "Check Example Domain" --url https://example.com --close
webhand do --engine docker:cloakbrowser --goal "Check Example Domain" --url https://example.com --close

# Generic Docker CDP image
WEBHAND_DOCKER_IMAGE=myorg/cdp-browser:latest WEBHAND_DOCKER_PORT=9222 \
  webhand do --engine docker --goal "Check Example Domain" --url https://example.com --close

# Attach to an already-running container (webhand will not stop it on session close / --close)
docker run --rm -d -p 127.0.0.1:8787:8787 ghcr.io/cloudflare/kitesurf
WEBHAND_KITESURF_DOCKER_URL=ws://127.0.0.1:8787/devtools/browser \
  webhand do --engine docker:kitesurf --goal "Check Example Domain" --url https://example.com --close
```

### Limits

- No window or saved profile (`--headed`, `[person]` steps, `playbook record`, and `--profile NAME` are refused). `--auth` is supported.
- `--file`, `--download-dir`, `--har`, and `--mode explore` are refused (`localFiles: false`, `har: false`, `explore: false`).
- `allow_domains` and Playbooks/sites with `allowed_domains` are refused (`allowedDomains: false`).
