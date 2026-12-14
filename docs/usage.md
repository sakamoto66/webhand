# webhand usage guide

English | [日本語](usage.ja.md)

Task-oriented workflows for delegating browser work through your coding agent (**Claude Code**, **Antigravity**, **OpenAI Codex CLI**, or any MCP client).

- First-time install & setup: [README.md](../README.md#quick-start)
- Complete MCP tool, CLI, schema, engine, and environment-variable spec: [Reference](reference.md)
- All docs index: [docs/README.md](README.md)

---

## 1. Verify your setup first

After installing the plugin (which registers `webhand mcp`) and exporting `TYPESAFE_API_KEY` (see [Quick start](../README.md#quick-start)), verify your environment:

```bash
npx -y webhand@latest doctor           # checks Node.js >= 22, Chrome/WSL, headless-shell, TYPESAFE_API_KEY, workspace
npx -y webhand@latest doctor --vision  # optional: verifies Jev Vision box API with a 320x320 test image
npx -y webhand@latest playbook list    # lists saved playbooks and remembered site hosts
```

If `doctor` prints `[FAIL]`, follow its `fix:` line before starting a run. (Install globally with `npm i -g webhand` to drop the `npx -y webhand@latest` prefix.)

---

## 2. Workflows by job

Prefer the **7 MCP tools** (`browser_do`, `browser_read`, `browser_act`, `browser_verify`, `browser_inspect`, `browser_playbook`, `browser_session`) when the `webhand` MCP server is connected. If MCP is not configured, `/webhand` or direct `webhand` CLI commands work identically with 1-to-1 options.

### Delegate a task (`browser_do` / `webhand do`)

```text
On HOTEL PLANISPHERE, book 2 nights for 2 people starting next month's first Saturday
```

What happens:
1. **Plan & confirm**: Your agent checks available playbooks (`browser_playbook` / `webhand playbook list`), builds the goal, step hints, and explicit `values` (`--value LABEL=VALUE`), and asks for any missing inputs. Before making real-service changes (booking, buying, sending, deleting), it confirms with you.
2. **Auto-open & match**: `browser_do` / `webhand do` automatically opens an isolated throwaway session (or a saved `--profile` / `--auth` if selected), matches any approved playbook for that domain/goal, and injects Site Memory (`~/.webhand/memory/`) directly into Jev at 0 host tokens.
3. **Operate (DOM + Vision fallback)**: Jev picks clicks, selects, and typed values from observed page elements and your listed `values` only. When DOM cannot see a control (Canvas, icon button, unlabeled input), webhand falls back to Jev Vision `box` on a viewport JPEG without sending images to the host LLM. If a password, 2FA code, or CAPTCHA appears (`needs_human`), Chrome (`headed: true` / `--headed`) hands control to you; type directly in Chrome and resume with `human_done: true` / `--human-done`.
4. **One-shot vs. multi-turn**: Pass `close: true` / `--close` for simple one-shot tasks so a `done` run closes immediately in 1 host LLM turn. For multi-turn workflows, continue with `--note "..."` (or `--restart --note "..."`), intervene with one surgical `browser_act` / `webhand act ... --resume` if `status: "stuck"`, check the result, and always close the session via `browser_session(action: "close")` / `webhand session close`.

---

### Read, extract data, and ask visual questions (`browser_read` / `webhand read`)

`browser_read` / `webhand read` reads the live page without modifying it across 5 modes:

- **Summary (`summary`)**: Compact visible page text and region outline (`--read KIND` adds a one-shot read layer such as `table`, `list`, `outline`, `link`, `text`).
- **Element search (`elements`)**: Keyword/role-filtered interactive elements (`--query "checkout"`), or `--all` to include offscreen elements.
- **Deterministic DOM extraction (`extract`)**: Extracts `table`, `list`, `link`, `fields`, or `text` directly from the DOM without LLM paraphrasing, reporting `COMPLETE` or `PARTIAL` with source metadata:
  ```bash
  webhand read extract --kind table --within main --format markdown --out plans.md
  ```
- **List-to-detail scan (`drilldown`)**: Filters list rows in parallel with Jev, opens each matching row's detail page via GET navigation, extracts requested `--fields`, and returns structured JSON (`--match`, `--link-text`, `--fields`, `--max-items`, `--more`).
- **Jev Vision Q&A (`visual`)**: Answers a visual question (or discrete `--choice` options) from a compressed viewport JPEG via Jev Vision `noul`/`choice` — **0 image tokens sent to your host LLM**:
  ```bash
  webhand read visual --question "Is the chart showing an upward trend?" --choice yes --choice no
  ```

For strict read-only workflows, start with `browser_do(mode: "read_only")` / `webhand do --mode read_only`. Non-GET form submits, file uploads, and buttons outside forms are refused unless you explicitly approve them via `allow_controls` / `--allow-control "Name"` (guarded by webhand's PreToolUse confirmation hook).

---

### Verify acceptance criteria & track Playbook regressions (`browser_verify` / `webhand verify`)

Verify expectations against the live page without trusting `status: "done"` alone:

- **Deterministic DOM checks**: `text:`, `no-text:`, `field:Label=Val`, `checked:Label=true|false`, `count:role=row=3`, `url:`, `title:`. Add `--read-whole` (`read_whole: true`) when an expectation is offscreen.
- **Jev Vision checks**: Prefix any visual assertion with `visual:` (evaluated via Jev Vision `noul` with 0 host image tokens):
  ```bash
  webhand verify --check "text:Booking Confirmed" --check "visual:Green checkmark badge is visible"
  ```
- **Playbook regression tracking**: Run `checks` defined in an approved playbook and compare against the previous recorded verdict in `~/.webhand/playbooks-state/`:
  ```bash
  webhand verify --playbook hotel-planisphere/reserve --param checkin=2026/05/02 --read-whole
  ```
  Each item is classified as `PASS`, `NEW FAIL`, `STILL FAILING`, `RECOVERED`, `INCONCLUSIVE`, or `CHANGED` (when the playbook's digest changed). Pass `--production` (`production: true`) on real services to refuse playbooks whose `mode` is not `read_only`.

---

### Inspect tabs, console, network, downloads & exploratory testing (`browser_inspect` / `webhand inspect`)

Manage and inspect runtime signals in the active session:

- `tabs`: List, switch, open, or close tabs (`--tab-action list|switch|new|close --tab 2 --url ...`).
- `console` / `network`: Inspect bounded ring buffers of console errors/messages or HTTP responses/failures (`--filter 500`).
- `downloads`: List files saved during the session when started with `--download-dir DIR`.
- `findings`: Collect anomaly candidates (`console_error`, `pageerror`, `http_5xx`, `request_failed`, `dead_end`, `out_of_scope`) from an exploratory session.

To hunt for bugs in a **test environment only**:

```bash
webhand do --mode explore --allow-domain localhost:3000 --max-total-actions 30 \
  --url http://localhost:3000/checkout --goal "Try invalid coupon codes and boundary quantities"
webhand inspect findings
```

`mode: "explore"` refuses `--profile` (only throwaway sessions or test-account `--auth` are permitted), aborts requests outside `--allow-domain` (including redirects), and logs anomaly candidates without claiming verdicts — reproduce each candidate in a fresh session to confirm.

---

### Playbooks, Site Memory & CSV/JSON batch runs (`browser_playbook` / `webhand playbook`)

```mermaid
flowchart LR
  S["Session history or<br/>live Chrome recording"] --> D["draft Playbook<br/>(.webhand/playbooks/*.toml)"]
  D --> T["Trial with<br/>--allow-draft"]
  T --> A["User approves<br/>(playbook approve)"]
  A --> R["Auto-matched in do<br/>& CLI batch runs"]
```

- **Starter templates**: Copy and adapt an example from [`examples/playbooks/`](../examples/playbooks/) (`hotel-planisphere/reserve.toml`, `hotel-planisphere/guests.sample.csv`, `internal-form/submit.toml`) into `.webhand/playbooks/` (project-shared via Git) or `~/.webhand/playbooks/` (personal).
- **Save or record a `draft` playbook**:
  - From an active session (automatically redacts typed values into `params` and strips query strings):
    ```bash
    webhand playbook save myservice/search --from-session
    ```
  - From a live human demonstration in Chrome:
    ```bash
    webhand playbook record myservice/search --url https://example.com
    ```
  - Trial a draft with `webhand do --playbook myservice/search --param q=hello --allow-draft`, review the TOML, then approve with `webhand playbook approve myservice/search` (only after user confirmation).
- **Domain boundary**: Playbooks specify `domains = ["app.example.com"]` so `do` refuses start URLs and blocks document navigations (including redirects and SSO hosts) outside those hosts. See [Allowed domains](reference.md#allowed-domains).
- **CSV / JSON batch runs (CLI)**: Run an approved playbook across every row of a CSV or JSON file (each row runs sequentially in its own isolated session with `close: true`):
  ```bash
  webhand playbook run hotel-planisphere/reserve --input examples/playbooks/hotel-planisphere/guests.sample.csv
  ```
- **Automatic Site Memory**: webhand automatically records successful transitions, non-PII lessons (`do --note`), and Vision landmarks per page shape in `~/.webhand/memory/<host>.json` and injects them only into Jev. Inspect or clear it with `webhand playbook memory [HOST] [--clear]`.

---

## 3. Choosing a session & login strategy

| Mode | Persistence | Engines | Best for |
| --- | --- | --- | --- |
| Default (neither `--profile` nor `--auth`) | Deleted on `session close` / `--close` | All | Public sites, clean-state tests |
| `--profile NAME` | Persistent webhand Chrome profile | Chrome (`chrome`, `chrome:windows`) only | Daily signed-in workflows (`webhand session profile_login NAME --url ...`) |
| `--auth NAME` | Snapshot of cookies & localStorage (`webhand session auth_save NAME`) | All (including `headless-shell`) | Headless runs, `--mode explore` with a test account, batch runs (cannot combine with `--profile`) |

> **Privacy reminder:** Pages viewed while signed in (and viewport JPEGs on visual fallback, `visual_target`, `mode: "visual"`, or `visual:` checks) are sent to Jev (TypeSafe API). webhand never connects to your everyday Chrome profile, and you always enter credentials directly in Chrome.

---

## 4. Direct CLI cheat sheet (for people)

Normally your coding agent calls the 7 MCP tools (or matching CLI commands) for you. People commonly run these commands directly:

```bash
webhand doctor                                                     # check Node, Chrome/WSL, API key, workspace
webhand doctor --vision                                            # test Jev Vision box API connectivity
webhand playbook list                                              # list playbooks & remembered site hosts
webhand playbook memory example.com                                # inspect site memory (`--clear` to forget)
webhand playbook record svc/proc --url https://example.com         # record a demonstration in Chrome
webhand playbook approve svc/proc                                  # approve a reviewed draft playbook
webhand playbook run svc/proc --input rows.csv                     # batch-run an approved playbook over CSV/JSON
webhand session list                                               # list open sessions
webhand session profile_login work --url https://example.com/login # sign in once to a dedicated webhand profile
webhand session auth_list                                          # list saved login names (never prints contents)
webhand mcp                                                        # start the MCP stdio server
```

For all 7 MCP tools, 9 CLI commands, exit codes, and environment variables, see [Reference](reference.md#commands).

---

## 5. Common pitfalls

| Symptom | Fix |
| --- | --- |
| Setup issue or unsure what is missing | Run `webhand doctor` and follow its `fix:` lines |
| `TYPESAFE_API_KEY` is not set | Export it in your shell profile (`~/.bashrc`, `~/.zshrc`) and restart your coding agent; never put it in `.env` |
| `doctor --vision` fails | Confirm `TYPESAFE_API_KEY` is valid and `TYPESAFE_MODEL` (default `jev-latest`) supports Vision |
| On WSL, Windows Chrome is not used | Enable `networkingMode=mirrored` in `%USERPROFILE%\.wslconfig`, run `wsl --shutdown`, and pass `--chrome windows` or `WEBHAND_ENGINE=chrome:windows` ([WSL setup](reference.md#using-windows-chrome-from-wsl)) |
| Inside this repo, `npx -y webhand@<version>` says `not found` | Run `npm run build && npm link`, or use `npx -y webhand@latest` |
| Playbook is refused as `draft` | Trial with `--allow-draft`; run `playbook approve <id>` only after reviewing |
| Navigation refused by `domains` / `allow_domains` | Verify the host (and every SSO redirect host) is listed in the playbook's `domains` or `--allow-domain` |
| `do` stops with `status: "stuck"` | Perform one surgical `browser_act` / `webhand act ... --resume` (or pass `--note "..."` to `do`) |
| A run ended `uncertain` | Do not retry blindly — check the real page with `read`, close with `session close --status abandoned`, and report |
