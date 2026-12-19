# wiz-browser reference

English | [日本語](reference.ja.md)

Complete specification behind the [README](../README.md): storage layout, role boundaries, Jev Vision & outcomes, sessions, engines, the 7 MCP tools, experience memory (Site Memory & Playbooks), page regions, list scans, tabs, logs, and file transfers.

## Where things are stored

wiz-browser uses two locations: one per user (`~/.wiz-browser/`) and one per project (`.wiz-browser/`).

| Scope | Path | Contents |
| --- | --- | --- |
| User | `~/.wiz-browser/` (override with `WIZ_BROWSER_HOME`) | `playbooks/<id>.toml` and `playbooks/<site>/_site.toml` (personal playbooks & site profiles), `playbooks-state/<id>.json` (mode `0600`; regression check history), `memory/<host>.json` (site memory; migrates legacy `knowledge/` automatically), `runs/` (JSONL run & recording logs and optional screenshots), `state/` (open session files, saved Chrome profiles, and `auth/` saved logins) |
| Project | Nearest `.wiz-browser/playbooks/` walking up from cwd | `<id>.toml` and `<site>/_site.toml` (project-shared in Git; overrides user entries on duplicate id) |

- A playbook or site profile for a local page (a `file://` URL, a local path, or a loopback, private-IP or `.localhost` address in `start_url`, `base_url`, `pages[].url` or `domains`) cannot be saved user-wide (`scope: "user"` is an error, and so are approving and `migrate` there). Save it in the project.
- Login state, saved profiles, site memory, regression state, and run logs live only in the user folder (`~/.wiz-browser/`), never in the project.
- The Jev API key is never stored in a file; it is read only from the `TYPESAFE_API_KEY` environment variable.
- Run folders older than 30 days (`WIZ_BROWSER_RUNS_KEEP_DAYS`) are pruned automatically at most once a day when a new session starts. Only folders named by timestamp under `runs/` (or one level below) are removed. New run folders (`0700`) and logs (`0600`) are readable by you only.

```mermaid
flowchart LR
  AG["Coding Agent<br>(MCP)"] -->|"browser_do"| RT["wiz-browser Runtime"]
  PB["Playbooks (.toml)<br>& Site Memory"] -->|"auto-matched"| RT
  RT -->|"CDP"| BR["Browser<br>(Chrome / headless-shell / Docker / Cloud)"]
  RT -->|"DOM state + Vision JPEG"| JEV["Jev (TypeSafe API)<br>chooses element/value or box/noul"]
```

## Division of roles

| Who | Role |
| --- | --- |
| Host coding agent | Plans the goal and steps, provides typed `values` / `files`, confirms real-service mutations with the user, checks results (`browser_read` / `browser_verify`), intervenes (`browser_act` / `note`), and closes sessions |
| Jev (TypeSafe API) | Picks observed element indices and host-provided value indices toward the goal, and answers Vision `box` / `noul` / `choice` queries on viewport JPEGs |
| Runtime (`wiz-browser`) | Restricts choices to observed elements and host values, checks freshness immediately before each action, enforces `read_only` / `allow_domains` / `explore` guards, never retries uncertain mutations, and runs research `verify()` hooks |

### `browser_do` status outcomes

| Status | Meaning | Next action by host agent |
| --- | --- | --- |
| `done` | Jev reported the goal reached (`GOAL_REPORTED`) | Verify actual page (`text` / `browser_read` / `browser_verify`), then close (`close: true` or `browser_session` close) or continue with `note` |
| `needs_plan` | A new session has no `items` and no ordered steps: the page, its fields, and the item format are in `plan_request` | Write `items` (`id`, `what`, `done_when`, `requires?`, `kind?`, `actor?`, `type?`) and call `browser_do` again with the same session |
| `needs_value` | An input field needs text and no provided value fits | Supply `values: { "Label": "Val" }` (asking the user if unknown) and call `browser_do` |
| `needs_human` | Sign-in, 2FA, CAPTCHA, or `[person]` step requires the user in `headed: true` Chrome | Ask user to complete the step in Chrome, then call `browser_do` with `human_done: true` |
| `escalate` | Jev escalated an unrequested irreversible action or unexpected page | Read `needs.why`, confirm with user if needed, and continue with `browser_do` with `note` (and optional `values` / `url`) |
| `stuck` | 3 non-wait actions without page change, scroll/click/hover loop, repeated `NOT_VISIBLE` with unseen frames/canvases, or non-idempotent click repeat | Pass `note` or perform one surgical `browser_act(..., resume: true)` |
| `blocked` | No valid action forward | Revise via `note` / `restart` / `url` or close with `browser_session(action: "close", status: "blocked")` |
| `read_only` | `mode: "read_only"` refused a non-GET submit, upload, button outside a form, or unapproved visual click | Read without acting, ask user before approving `allow_controls`, or close |
| `uncertain` | Mutation outcome unclear (`MutationUncertain`, exit code `4`) | **Never retry automatically**; inspect page via `browser_read`, close as `abandoned`, and report |
| `budget` | Attempt budget (`30` executed actions / `60` decisions) or `explore` `max_total_actions` reached (exit code `5`) | Call `restart: true` (up to `3` attempts) or close with `browser_session(action: "close", status: "budget")` |
| `jev_failed` | Jev returned no usable decision (nothing executed) | Retry `browser_do`, continue with `note`, or use `browser_act` |
| `error` | Runtime error before outcome | Inspect error message and close session |

### Hybrid DOM + Jev Vision fallback

- Normal steps run on lightweight DOM observations (`0` images sent).
- When DOM cannot locate a target (`NOT_VISIBLE`) or the loop is about to stop with `STUCK`, `VisionFallback` (`src/agent/vision-fallback.ts`) captures a compressed viewport JPEG (quality `70`) and asks Jev Vision `box` + `noul` (`visible`) to locate the target control (up to `2` fallbacks per URL, skipping identical unchanged page states).
- Before clicking, wiz-browser inspects the underlying DOM point (`inspectPoint`) so `mode: "read_only"` still refuses unapproved controls or form submissions. Successful visual actions that change the page record a landmark in Site Memory.
- **Zero image tokens reach the host LLM**: screenshots are exchanged strictly between wiz-browser and Jev.

### Non-idempotent repeat click guard

When Jev chooses again a click that sent an HTTP request (any method other than `GET`, `HEAD`, or `OPTIONS`) and left the page unchanged, wiz-browser refuses to run it and stops with `status: "stuck"` (`REPEATED_CLICK`) so the server is not hit twice blindly.

## Sessions

| Option | Description |
| --- | --- |
| Default (neither `profile` nor `auth`) | A temporary profile, starts logged out and deleted on `browser_session` close / `close: true` |
| `profile` | A persistent Chrome profile dedicated to wiz-browser (`chrome` / `chrome:windows` only) |
| `auth` | A new session seeded with saved cookies and localStorage from `~/.wiz-browser/state/auth/NAME.json` (works on any engine) |

```text
browser_session(action: "profile_login", name: "work", url: "https://example.com/login")   # user signs in, then closes Chrome
browser_session(action: "profile_list")
browser_session(action: "profile_delete", name: "work")

# Or snapshot cookies + localStorage from an active session for headless / any-engine reuse:
browser_do(headed: true, goal: "Wait for manual login", url: "https://example.com/login")
browser_session(action: "auth_save", name: "work")
browser_do(auth: "work", goal: "...", url: "https://example.com/", close: true)
browser_session(action: "auth_list")
browser_session(action: "auth_delete", name: "work")
```

- wiz-browser never connects to your everyday Chrome profile (Chrome 136+ also refuses remote debugging on the default profile). Saved Chrome profiles live in `~/.wiz-browser/state/profiles/` on Linux and `%LOCALAPPDATA%\wiz-browser\profiles\` on Windows.
- `auth` cannot be combined with `profile` on the same session. Auth files (`mode 0600`) act as credentials: never print, paste, or commit them.
- **Several sessions at once**: pass `session: "NAME"` (`1–40` characters matching `[A-Za-z0-9_-]`, default `"default"`). Each session keeps its own browser process, lock (`state/session[-ID].lock`), state (`state/session[-ID].json`), and remembered tab (`state/tab[-ID]`). Only one command runs on a given session ID at a time.
- **Pages viewed while signed in (and viewport JPEGs for Vision) are sent to Jev (TypeSafe API).** Inform the user before using `profile` or `auth`.

## Using Windows Chrome from WSL

Use `WIZ_BROWSER_ENGINE=chrome:windows` to launch Windows `chrome.exe` from WSL. The default (`auto`) uses `headless-shell` or Linux `chrome`.

Windows Chrome listens for debugging on Windows `127.0.0.1`, so WSL networking must be set to mirrored:

```ini
# %USERPROFILE%\.wslconfig
[wsl2]
networkingMode=mirrored
```

Then restart WSL by running `wsl --shutdown` in PowerShell. Local file URLs are opened as `file://wsl.localhost/...`.

## Headless shell

`WIZ_BROWSER_ENGINE=headless-shell` (or `auto` when installed and neither `headed: true` nor `profile` is passed) runs the session on `chrome-headless-shell`, Chromium's windowless build. It is the same Chromium engine as Chrome (real layout, multiple tabs, page stays between commands) without needing a daemon, using roughly half the memory of `chrome --headless=new` (~240–260 MB vs ~350–470 MB).

- **Discovery**: Searches `WIZ_BROWSER_HEADLESS_SHELL`, `PATH`, or Playwright's cache (`~/.cache/ms-playwright` / `PLAYWRIGHT_BROWSERS_PATH`).
- **Viewport**: The universal default viewport across engines is **`1280x720`** (configurable via `WIZ_BROWSER_VIEWPORT=WIDTHxHEIGHT` or a Playbook's `viewport`, valid range `200..8192`). Chrome adds `87px` of height for browser UI (`--window-size=1280,807`), whereas `headless-shell` has no UI (`1280,720`), keeping the observed page area identical.
- **Limits**: No visible window and no saved Chrome profile (`headed: true`, `[person]` steps, `playbook record`, and `profile` are refused). Use `auth` when headless runs need sign-in.

## Lightpanda

`WIZ_BROWSER_ENGINE=lightpanda` runs the session on [Lightpanda](https://lightpanda.io) (`lightpanda` on `PATH`). Because Lightpanda drops pages when a CDP connection closes, `src/ipc/daemon.ts` starts `lightpanda serve` and holds one CDP connection over an owner-only unix socket until `browser_session(action: "close")` / `close: true`.

Limits:
- No `profile`, `headed: true`, `[person]` steps, `playbook record`, `files`, `download_dir`, `har`, or `mode: "explore"`. `auth` is supported.
- `file:` URLs cannot be opened (serve pages over HTTP) and only one tab is supported (`target="_blank"` / `window.open` logs `window_ignored`).
- Simulated layout and placeholder screenshots: Vision fallback, `read visual`, and `visual:` checks are unavailable or inconclusive.
- `allow_domains` / Playbook `allowed_domains` are enforced across document requests and redirects.

## Obscura

`WIZ_BROWSER_ENGINE=obscura` runs the session on [Obscura](https://github.com/h4ckf0r0day/obscura) (Rust, V8) via `src/ipc/daemon.ts` (`WIZ_BROWSER_OBSCURA` or `PATH`). Unlike Lightpanda, it renders real layout and screenshots.

- Set `WIZ_BROWSER_OBSCURA_ALLOW_PRIVATE=1` only for local/private test pages (Obscura blocks loopback/private addresses by default).
- Same window/profile/file limits as Lightpanda; additionally refuses `allow_domains` / Playbook `allowed_domains` (cannot intercept redirects before sending).
- Injects compatibility shims (`src/browser/scripts/compat.ts`) for `select.selectedOptions`, `isContentEditable`, and named form controls. `window.open` logs `window_ignored`; `target="_blank"` navigates in the same tab.

## Browser Run

`WIZ_BROWSER_ENGINE=cloudflare:chrome` and `WIZ_BROWSER_ENGINE=cloudflare:kitesurf` run remotely on [Cloudflare Browser Run](https://developers.cloudflare.com/browser-run/) via CDP using `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` ("Browser Rendering - Edit").

- **Opened pages and `auth` logins are sent to Cloudflare.** Tell the user before running.
- `cloudflare:chrome`: Headless Chromium with `keep_alive=1200000` (20-minute idle timeout).
- `cloudflare:kitesurf`: Stateless non-Chromium beta engine with no `keep_alive` (60-second idle timeout).
- Both refuse `profile`, `headed: true`, `[person]`, `playbook record`, `files`, `download_dir`, `har`, `mode: "explore"`, and `allow_domains` / Playbook `allowed_domains`.

## Docker engines (`docker:cloakbrowser`, `docker:kitesurf`, `docker`)

See [Browser engines](engines.md#docker-engines-dockercloakbrowser-dockerkitesurf-docker) for the full Docker CDP engine specification, managed vs. external modes, environment variables, and limits.

## Allowed domains

Playbook / site-profile `allowed_domains` (opt-in) and `browser_do(allow_domains)` restrict where document navigations may go (normal `domains` only enables auto-matching). Each entry matches the host and its subdomains (and exact port if specified). Outside hosts are refused on initial URLs, `note` / `--url` navigation, and redirect hops (including SSO/IdP hops, so list all sign-in hosts). Only `Document` requests are checked in normal mode; scripts, images, and fetch/XHR continue normally.

| Engine | What is blocked |
| --- | --- |
| `lightpanda` | Every document request and redirect hop from start until close |
| `chrome`, `chrome:windows`, `headless-shell` | Every document request in every tab and frame (including redirects) while a wiz-browser command is running; background navigations between commands are not blocked |
| `obscura`, `cloudflare:*`, `docker:*` | Refused at startup (`allowedDomains: false`) |

This is a safety guard, not a network firewall; use a proxy or firewall where hard network isolation is required.

### The `explore` mode boundary

`mode: "explore"` with `allow_domains` and `max_total_actions` refuses **every** request outside `allow_domains` — including scripts, images, fetch/XHR, and redirect hops — from the initial navigation and logs each refusal as `out_of_scope` in `browser_inspect(what: "findings")`. **Not blocked**: WebSocket connections, requests initiated by an already-registered service/shared worker, and requests fired between tool calls.

## Tools

Browser operations are **7 MCP tools**, served by `wiz-browser mcp`. The CLI has only two commands: `mcp` and `doctor` (read-only environment diagnostic: `--engine`, `--vision`, `--json`). If not installed globally, prefix them with `npx -y wiz-browser@latest`. Each tool's inputs are described in its MCP schema.

| MCP Tool | Purpose |
| --- | --- |
| `browser_do` | Goal-driven Jev execution (auto-session, auto-playbook, Site Memory, DOM + Vision fallback, optional `close: true`) |
| `browser_read` | `summary`, keyword-filtered `elements` (`query` / `all`), deterministic DOM `extract`, `drilldown`, or Jev `visual` Q&A |
| `browser_act` | Single surgical DOM or `visual_target` action (`navigate`, `click`, `fill`, `select`, `scroll`, `press`, `wait`, `upload`, `tab`, optional `resume: true`) |
| `browser_verify` | Deterministic DOM checks (`text:`, `no-text:`, `field:`, `checked:`, `count:`, `url:`, `title:`), Jev Vision `visual:` checks, and Playbook regression diffs |
| `browser_inspect` | `tabs` (`tab_action`), `console`, `network`, `findings`, `downloads` |
| `browser_playbook` | `list`, `get`, `save` (`from_session` / `from_log` / `kind: "site"`), `approve`, `record` / `record_start` / `record_stop`, `migrate`, `memory` (`clear`) |
| `browser_session` | `close` (`status`), `list`, `profile_login\|profile_list\|profile_delete`, `auth_save\|auth_list\|auth_delete` |

- Prefix any step in `steps` with `[person] ` to mark a human-executed step (requires `headed: true`).
- `checklist` replaces ordered steps with an unordered checklist. Code judges `done_when` when it is a `check` expectation (`field:`, `url:`, `text:`, …); Jev judges the others and picks the next item when more than one is ready. `requires` is an AND of ids, and an array entry is an OR. `actor: "human"` and `actor: "host"` items stop for the person or the host agent. `type: "event"` items stay done across attempts; `type: "state"` items are judged again on every page.
- Every new session without `items` returns `needs_plan` with the observed page, fields, and checklist format. Existing sessions without a checklist are also paused for planning. Ordered `steps`, separate `expect`, and `list_mode` are no longer accepted; use checklist items (`kind: "compare"` / `"collect"`) and `done_when` predicates instead.
- `actor: "human"` items stop for the person. Resume with `human_done: true`; `actor: "host"` and `kind: "read"` items return `escalate`, then report completed IDs in `completed_items` after host-side work.
- `har: true` (or `WIZ_BROWSER_HAR=1`) on `browser_do` (Chrome or `headless-shell` only) runs a detached CDP HAR 1.2 recorder across commands and writes the HAR file atomically (mode `0600`) when `browser_session(action: "close")` / `close: true` runs (defaulting to `<log>.har` beside the log when `WIZ_BROWSER_HAR=1` or `har: true`). HAR files contain cookies, query strings, and payloads: never commit or share them.

### Exit codes

| Code | Name | Meaning |
| --- | --- | --- |
| `0` | `OK` | Command succeeded (`doctor` ready, `verify` all PASS, `extract` COMPLETE, `findings` none) |
| `1` | `FAILED` | Error or `CliExit` (`doctor` not ready) |
| `2` | `USAGE` | Invalid `doctor` arguments (`UsageError`) |
| `3` | `STALE` | Page changed before an `browser_act` operation (nothing executed) |
| `4` | `UNCERTAIN` | Outcome of a browser mutation is unclear (`MutationUncertain`, never retried) |
| `5` | `BUDGET` | Attempt or `explore` action budget exhausted |
| `6` | `CHECK_FAIL` | `verify` had at least one `FAIL`, or `expect_count` mismatched |
| `7` | `CHECK_INCONCLUSIVE` | `verify` returned `INCONCLUSIVE` |
| `8` | `EXTRACT_PARTIAL` | `extract` returned `PARTIAL` (missing columns or incomplete read) |
| `9` | `FINDINGS` | `browser_inspect(what: "findings")` reported at least one anomaly candidate |

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | *(required for `browser_do` / `read visual` / `browser_act(visual_target)` / `verify visual:` / `doctor --vision`)* | Jev (TypeSafe API) key. Read only from the environment, never from `.env` |
| `TYPESAFE_MODEL` | `jev-1.16.0` | Model name sent to the TypeSafe API |
| `WIZ_BROWSER_HOME` | `~/.wiz-browser` | User data root (`playbooks/`, `playbooks-state/`, `memory/`, `runs/`, `state/`) |
| `WIZ_BROWSER_LOG` | `~/.wiz-browser/runs/<stamp>/<name>.jsonl` | Override the JSONL run log file path (default creates a timestamped folder under `runs/`) |
| `WIZ_BROWSER_RUNS_KEEP_DAYS` | `30` | New sessions remove run folders older than this many days (at most once a day; `0` keeps all) |
| `WIZ_BROWSER_ENGINE` | `auto` | Default browser engine (`auto`, `chrome`, `chrome:windows`, `headless-shell`, `lightpanda`, `obscura`, `cloudflare:chrome`, `cloudflare:kitesurf`, `docker:cloakbrowser`, `docker:kitesurf`, `docker`) |
| `WIZ_BROWSER_VIEWPORT` | `1280x720` | Viewport override `WIDTHxHEIGHT` (`200..8192`; overridden by Playbook `viewport`) |
| `WIZ_BROWSER_MEMORY` | `1` | Set `0` to disable site-memory recording and offering (legacy: `WIZ_BROWSER_KNOWLEDGE`) |
| `WIZ_BROWSER_MEMORY_USE` | `1` | Set `0` to keep recording but stop offering it (Vision landmarks; legacy: `WIZ_BROWSER_KNOWLEDGE_USE`) |
| `WIZ_BROWSER_MEMORY_SITE` | unset | A site id that keys the site memory of local addresses (loopback, private IP, `file://`), whatever the port. Without it, an approved site profile's id is used, else host:port. A declared id is stored user-wide; otherwise the memory is stored in the project |
| `WIZ_BROWSER_PLAN_KNOWLEDGE` | `1` | Set `0` to leave `site_knowledge` out of the `needs_plan` and stop replies to the host; Jev keeps its facts |
| `WIZ_BROWSER_REVIEW` | `1` | Set `0` to leave `review` out of the close reply |
| `WIZ_BROWSER_SCREENSHOTS` | *(off)* | Set `1` (or pass `screenshots: true`) to save PNG screenshots alongside the run log (`<log>-screenshots/`, not sent to Jev) |
| `WIZ_BROWSER_HAR` | *(off)* | Set `1` (or pass `har: true`) to record a CDP HAR 1.2 file beside the run log (`<log>.har`, local Chrome engines only; never share/commit) |
| `WIZ_BROWSER_HEADLESS_SHELL` | *(auto-detect)* | Explicit path to the `chrome-headless-shell` binary |
| `WIZ_BROWSER_OBSCURA` | *(PATH)* | Explicit path to the `obscura` binary |
| `WIZ_BROWSER_OBSCURA_ALLOW_PRIVATE` | *(off)* | Set `1` to allow Obscura to open loopback/private addresses (local test pages only) |
| `CLOUDFLARE_ACCOUNT_ID` | — | Required for `cloudflare:chrome` / `cloudflare:kitesurf` |
| `CLOUDFLARE_API_TOKEN` | — | Required for `cloudflare:chrome` / `cloudflare:kitesurf` ("Browser Rendering - Edit") |

For Docker CDP environment variables (`WIZ_BROWSER_CLOAKBROWSER_*`, `CLOAKBROWSER_LICENSE_KEY`, `WIZ_BROWSER_KITESURF_DOCKER_*`, `WIZ_BROWSER_DOCKER_*`, `WIZ_BROWSER_CDP_URL`), see [Browser engines — Environment variables](engines.md#environment-variables).

## Experience memory: Site Memory & Playbooks

### Site Memory

wiz-browser stores automatic experience in `~/.wiz-browser/memory/<host>.json` (mode `0600`; migrates `~/.wiz-browser/knowledge/` on first use). A local page (`file://`, loopback, private IP) opened inside a project (an existing `.wiz-browser/`, else the git root) is stored in that project's `.wiz-browser/memory/`, with a `.gitignore` that keeps it out of git. Per URL shape (numeric segments become `:n`, hex/UUIDs become `:id`, query values are stripped), it stores:

- **Transitions**: `click`, `select`, and `hover` controls (excluding controls inside list items/cards/rows and anything resembling email/URLs/long numbers), with `tried`, `changed`, `ok` (confirmed when `session close --status done` / `do --close` finishes), and target page shapes (`to`). Up to `200` pages/host and `30` transitions/page.
- **Candidate lessons (`lessons`)**: Short non-PII lessons (`<= 140` chars, up to `15`/page) passed with `lesson` (`browser_do` or `browser_session` close) (not `note`). **They are offered to neither Jev nor the host.** List them with `playbook memory HOST`; when the user approves one with `playbook approve --url URL --lesson TEXT`, it becomes a site-profile `fact` (the profile is created if there is none; a draft profile must be approved first). Reject one with `playbook memory --clear --url URL --lesson TEXT`. Over MCP, pass `url` and `lesson` to `browser_playbook` `approve` / `memory`.
- **What the host reads (`site_knowledge`)**: a `needs_plan` reply carries the approved facts for the current page. A stop reply carries the facts again, including those of the page it stopped on. The operations Site Memory recorded as having worked are shown to neither Jev nor the host. Trust the page first, then facts. A new MCP session returns `needs_plan` even when an approved playbook matches, with its steps as `suggested_items`; a CLI playbook run still runs the steps as they are.
- **Review (`review`)**: the reply to `session close` (and to `close: true`) hands over the material for shared experience: after a success the steps taken (propose a draft playbook and `facts`), after a failure the steps tried and those of an approved playbook or an earlier successful run on the site (compare them and record cause and countermeasure as a lesson). Nothing is written; saving and approving wait for the user's agreement, and the user commits. `WIZ_BROWSER_REVIEW=0` leaves it out.
- **Visual landmarks**: Normalized bounding boxes (`landmarks`, up to `15`/page) recorded when Vision fallback or `browser_act(visual_target)` succeeds.

### Playbooks & Site Profiles (`_site.toml`)

Playbooks (`<id>.toml`) and optional site profiles (`<site>/_site.toml`) live in the nearest `<project>/.wiz-browser/playbooks/` or `~/.wiz-browser/playbooks/`. Starter examples live under [`examples/playbooks/`](../examples/playbooks/).

```toml
# <site>/_site.toml (optional site-wide profile)
site = "hotel-planisphere"
title = "Hotel Planisphere"
status = "draft" # "draft" | "approved"
domains = ["hotel-example-site.takeyaqa.dev"]
base_url = "https://hotel-example-site.takeyaqa.dev/ja/"
facts = ["Check-in date takes YYYY/MM/DD"]

[login]
required = false
url = "https://hotel-example-site.takeyaqa.dev/ja/login.html"

[[pages]]
url = "https://hotel-example-site.takeyaqa.dev/ja/plans.html"
purpose = "Plan list"
```

```toml
id = "hotel-planisphere/reserve"
title = "Reserve a room on Hotel Planisphere"
status = "draft" # "draft" | "approved"
domains = ["hotel-example-site.takeyaqa.dev"]
# allowed_domains = ["hotel-example-site.takeyaqa.dev"] # optional strict boundary
start_url = "https://hotel-example-site.takeyaqa.dev/ja/plans.html"
mode = "normal" # "normal" | "read_only"
# viewport = "1280x720" # optional per-playbook viewport override
# focus = ["main"]
# skip = ["header"]
facts = [
  "Check-in date takes YYYY/MM/DD",
]
steps = [
  "Open the selected plan and switch to the new tab",
  "Fill check-in={checkin}, nights={nights}",
]
checks = [
  "text:予約を完了しました",
]

[params]
checkin = "Check-in date (YYYY/MM/DD)"
nights = "Number of nights"
```

- **Auto-matching**: When `browser_do` starts without `playbook`, approved site profiles and playbooks matching the start URL host (or resolved local `file://` path) supply `domainFacts`, optional `allowed_domains`, and `viewport`. A matching playbook is auto-selected only when all required `{param}` placeholders are provided (or none are required) and either a single candidate fits or its title/steps match the `goal`. `draft` entries are never auto-matched or run without `allow_draft`. Relative local `start_url` values resolve against the directory holding `.wiz-browser/` (or `$WIZ_BROWSER_HOME`).
- **Save, log distillation & recording**: `browser_playbook(action: "save", id, from_session: true)` distills the current session; `from_log` distills a recording or finished run JSONL log into a secret-redacted `draft` (marking `<redacted>` / `unsupported` as `[person]`, stripping query secrets). `record` (blocking, optional `save`) and `record_start` / `record_stop` (MCP persistent mode, non-blocking) record a human demonstration in `headed: true` Chrome.
- **Approve & migrate**: `browser_playbook(action: "approve", id)` transitions a playbook or site profile (`kind: "site"`) from `draft` to `approved` after user confirmation. `browser_playbook(action: "migrate")` converts legacy 0.x `services/` folders into `playbooks/`.
- **Regression checks**: `browser_verify(playbook)` evaluates all `checks` (DOM and `visual:`), compares against the previous results (`~/.wiz-browser/playbooks-state/<id>.json` for a user playbook, `.wiz-browser/playbooks-state/<id>.json`, kept out of git, for a project playbook) using the TOML `digest`, and classifies each check as `PASS`, `NEW FAIL`, `STILL FAILING`, `RECOVERED`, `INCONCLUSIVE`, or `CHANGED`.

## Page regions

An observation is capped at `6,000` characters of visible text, `250` actions (`200` offscreen actions nearest first), and `40` regions (`header`, `nav`, `main`, `form`, `fieldset`, `table`, `dialog`, `section`, etc.).

```text
main/form:Reservation/fieldset:Add-ons
nav#2
```

- `focus` regions come first (taking their text from the whole page); `skip` regions appear only in the summary. An open `dialog` comes first when a view filter is set.
- Action targets cover the whole page, and freshness (`marker`, `page_key`, `guards`) is always computed identically regardless of `focus` / `skip`.

## Reading beyond the viewport

Pass `read_kinds` on `browser_read` to attach a whole-page read layer (up to `12,000` characters across `outline`, `text`, `table`, `list`, `link`, `control`, `media`, or `none` to disable):

- Read layers are read-only; lines include `@ below Npx` cues so Jev knows where to scroll or act.
- Field values are never read by the read layer.

## Comparing & collecting in long lists

- **`kind: "compare"` (with `kind_args.criterion`)**: Scrolls from the top in viewport steps (`120px` overlap, up to `100` scrolls or `2s` idle at bottom), asking Jev per screen for the best item (`KEEP` / `NONE`), then scrolls back to the winning item and sets Jev's subgoal to acting on it.
- **`kind: "collect"` (with `kind_args.criterion`)**: Scans rows/cards/list items across screens (up to `100` scrolls, keeping up to `100` matched items), asking Jev in batches of `40` (`MATCH` / `NO`). If no `steps` were provided, `browser_do` returns immediately with `collected.items`.
- **`kind_args.more`**: Presses the named pagination/load-more button up to `10` times per scan when reaching the list end or bottom (never retried on `uncertain`, enforced against `read_only`).

## Tabs

- When multiple tabs are open, observations show `TABS: N open, this is tab K` and offer `TAB_n` controls. Jev can switch tabs, or the agent can run `browser_act(action: "tab", tab: N)` / `browser_inspect(what: "tabs", tab_action: "list"|"switch"|"new"|"close"`.
- Observations wait up to `5s` for newly triggered tabs to load; on Chrome / `headless-shell`, a `30s` connection stall closes blank unloaded tabs and logs `stuck_tabs_closed`.
- Tab selection persists across calls in `state/tab[-ID]`. Tab titles are page text and treated as untrusted data.

## Logs

Logs are written as append-only JSONL under `~/.wiz-browser/runs/<stamp>-<hex>/` (mode `0600`):

| Event `type` | Contents |
| --- | --- |
| `run_start` | Goal, masked start URL, task, playbook, safety mode |
| `page` | Region outline at start and after page changes (counts only, no text) |
| `call` | Tokens and latency per Jev API call |
| `step` / `step_result` | Executed action, region, typed value label & `text_chars` (never value text), `decided_by`, confidence, `page_changed` |
| `into_view` / `not_visible` / `stale` / `decision_dropped` | Scroll-into-view, missing targets, stale refusals (with `changed` part names), dropped decisions |
| `vision_fallback` | `attempt`, `visible`, `confidence`, `found` from Jev Vision fallback |
| `self_verify` / `tactical_recovery` | Self-verification (`expect`), `recover` outcome |
| `read_only_refused` / `repeat_refused` | Actions blocked by `read_only` or non-idempotent repeat click guard |
| `finding` | Anomaly signals (`console_error`, `pageerror`, `http_5xx`, `request_failed`, `dead_end`, `out_of_scope`) |
| `window_ignored` | Blocked popup URLs on single-tab engines |
| `compare_round` / `compare_end` / `collect_round` / `collect_end` / `more` | List scan progress and pagination presses |
| `drilldown_link` / `drilldown_fields` / `drilldown_end` | List-to-detail scan decisions and summary |
| `screenshot` / `screenshot_failed` | Only with `WIZ_BROWSER_SCREENSHOTS=1`, `screenshots: true`: PNG file in `<log>-screenshots/` and masked URL |
| `page_check` / `page_check_failed` | Document HTTP status, clipped title, bot-check markers (`cloudflare`, `recaptcha`, `hcaptcha`, etc.), visible text length |
| `jev_failed` / `error` | Jev diagnostic or runtime error |
| `run_end` | Final `status`, `reason`, `attempts`, `actions`, `decisions`, `verified` (`null` outside research wrappers) |

## Upload and download

- **Upload**: Specify permitted local files with `browser_do(files)` or `browser_act(action: "upload", target, file)`. Paths must reside inside the current working directory and common secret filenames (`.env*`, `id_rsa`, `*.pem`, `*.key`, `credentials`, `secrets*.json`) are refused. Jev only sees the `LABEL`, never the path.
- **Download**: Specify `browser_do(download_dir)` (local Linux Chrome or `headless-shell` only; not `chrome:windows`). Existing filenames receive ` (1)`. `browser_act` waits up to `1.5s` for a download to start; retrieve saved files via `inspect downloads`.
