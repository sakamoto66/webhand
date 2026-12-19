# wiz-browser usage guide

English | [日本語](usage.ja.md)

Task-oriented workflows for delegating browser work through your coding agent (**Claude Code**, **Antigravity**, **OpenAI Codex CLI**, **OpenCode**, **Pi**, or any MCP client).

- First-time install & setup: [README.md](../README.md#quick-start)
- Complete MCP tool, schema, engine, and environment-variable spec: [Reference](reference.md)
- All docs index: [docs/README.md](README.md)

---

## 1. Verify your setup first

After adding `wiz-browser` as an MCP server and exporting `TYPESAFE_API_KEY` (see [Quick start](../README.md#quick-start)), verify your environment:

```bash
npx -y wiz-browser@latest doctor           # checks Node.js >= 22, Chrome/WSL, headless-shell, TYPESAFE_API_KEY, workspace
npx -y wiz-browser@latest doctor --vision  # optional: verifies Jev Vision box API with a 320x320 test image
npx -y wiz-browser@latest playbook list    # lists saved playbooks and remembered site hosts
```

If `doctor` prints `[FAIL]`, follow its `fix:` line before starting a run. (Install globally with `npm i -g wiz-browser` to drop the `npx -y wiz-browser@latest` prefix.)

---

## 2. Workflows by job

Prefer the **7 MCP tools** (`browser_do`, `browser_read`, `browser_act`, `browser_verify`, `browser_inspect`, `browser_playbook`, `browser_session`) when the `wiz-browser` MCP server is connected.

### Delegate a task (`browser_do`)

```text
On HOTEL PLANISPHERE, book 2 nights for 2 people starting next month's first Saturday
```

What happens:
1. **Plan & confirm**: Your agent checks available playbooks (`browser_playbook`), builds the goal, step hints, and explicit `values` (`values`), and asks for any missing inputs. Before making real-service changes (booking, buying, sending, deleting), it confirms with you.
2. **Auto-open & match**: `browser_do` automatically opens an isolated throwaway session (or a saved `profile` / `auth` if selected), matches any approved playbook for that domain/goal, and records Site Memory (`~/.wiz-browser/memory/`).
3. **Operate (DOM + Vision fallback)**: Jev picks clicks, selects, and typed values from observed page elements and your listed `values` only. When DOM cannot see a control (Canvas, icon button, unlabeled input), wiz-browser falls back to Jev Vision `box` on a viewport JPEG without sending images to the host LLM. If a password, 2FA code, or CAPTCHA appears (`needs_human`), Chrome (`headed: true`) hands control to you; type directly in Chrome and resume with `human_done: true`.
4. **One-shot vs. multi-turn**: Pass `close: true` for simple one-shot tasks so a `done` run closes immediately in 1 host LLM turn. For multi-turn workflows, continue with `note` (or `restart: true` + `note`), intervene with one surgical `browser_act` if `status: "stuck"`, check the result, and always close the session via `browser_session(action: "close")`.

---

### Read, extract data, and ask visual questions (`browser_read`)

`browser_read` reads the live page without modifying it across 5 modes:

- **Summary (`summary`)**: Compact visible page text and region outline (`read_kinds` adds a one-shot read layer such as `table`, `list`, `outline`, `link`, `text`).
- **Element search (`elements`)**: Keyword/role-filtered interactive elements (`query: "checkout"`), or `all: true` to include offscreen elements.
- **Deterministic DOM extraction (`extract`)**: Extracts `table`, `list`, `link`, `fields`, or `text` directly from the DOM without LLM paraphrasing, reporting `COMPLETE` or `PARTIAL` with source metadata:
  ```text
  browser_read(mode: "extract", kind: "table", within: "main", format: "markdown", out: "plans.md")
  ```
- **List-to-detail scan (`drilldown`)**: Filters list rows in parallel with Jev, opens each matching row's detail page via GET navigation, extracts requested `fields`, and returns structured JSON (`match`, `link_text`, `fields`, `max_items`, `more`).
- **Jev Vision Q&A (`visual`)**: Answers a visual question (or discrete `choices` options) from a compressed viewport JPEG via Jev Vision `noul`/`choice` — **0 image tokens sent to your host LLM**:
  ```text
  browser_read(mode: "visual", question: "Is the chart showing an upward trend?", choices: ["yes", "no"])
  ```

For strict read-only workflows, start with `browser_do(mode: "read_only")`. Non-GET form submits, file uploads, and buttons outside forms are refused unless you pass `allow_controls`, which requires explicit user approval.

---

### Verify acceptance criteria & track Playbook regressions (`browser_verify`)

Verify expectations against the live page without trusting `status: "done"` alone:

- **Deterministic DOM checks**: `text:`, `no-text:`, `field:Label=Val`, `checked:Label=true|false`, `count:role=row=3`, `url:`, `title:`. Add `read_whole: true` when an expectation is offscreen.
- **Jev Vision checks**: Prefix any visual assertion with `visual:` (evaluated via Jev Vision `noul` with 0 host image tokens):
  ```text
  browser_verify(checks: ["text:Booking Confirmed", "visual:Green checkmark badge is visible"])
  ```
- **Playbook regression tracking**: Run `checks` defined in an approved playbook and compare against the previous recorded verdict in `~/.wiz-browser/playbooks-state/`:
  ```text
  browser_verify(playbook: "hotel-planisphere/reserve", params: { checkin: "2026/05/02" }, read_whole: true)
  ```
  Each item is classified as `PASS`, `NEW FAIL`, `STILL FAILING`, `RECOVERED`, `INCONCLUSIVE`, or `CHANGED` (when the playbook's digest changed). Pass `production: true` on real services to refuse playbooks whose `mode` is not `read_only`.

---

### Inspect tabs, console, network, downloads & exploratory testing (`browser_inspect`)

Manage and inspect runtime signals in the active session:

- `tabs`: List, switch, open, or close tabs (`tab_action: "list"|"switch"|"new"|"close"`, `tab_index`, `url`).
- `console` / `network`: Inspect bounded ring buffers of console errors/messages or HTTP responses/failures (`filter: "500"`).
- `downloads`: List files saved during the session when started with `download_dir`.
- `findings`: Collect anomaly candidates (`console_error`, `pageerror`, `http_5xx`, `request_failed`, `dead_end`, `out_of_scope`) from an exploratory session.

To hunt for bugs in a **test environment only**:

```text
browser_do(mode: "explore", allow_domains: ["localhost"], url: "http://localhost:3000/checkout",
  goal: "Try invalid coupon codes and boundary quantities")
browser_inspect(what: "findings")
```

`mode: "explore"` refuses `profile` (only throwaway sessions or test-account `auth` are permitted), aborts requests outside `allow_domains` (including redirects), and logs anomaly candidates without claiming verdicts — reproduce each candidate in a fresh session to confirm.

---

### Playbooks, Site Profiles (`_site.toml`), Teaching (`browser_playbook`)

```mermaid
flowchart LR
  S["Session, JSONL log, or<br/>live Chrome recording"] --> D["draft Playbook / _site.toml<br/>(.wiz-browser/playbooks/*.toml)"]
  D --> T["Trial with<br/>allow_draft"]
  T --> A["User approves<br/>(action: approve)"]
  A --> R["Auto-matched in browser_do"]
```

- **Site profiles (`<site>/_site.toml`) & task playbooks (`<site>/<name>.toml`)**: Store shared site-level `base_url`, `domains`, `[login]`, `[[pages]]`, `viewport`, and `facts` in `_site.toml` (`kind: "site"`), and procedure-specific `start_url`, `steps`, `params`, `checks`, `focus`/`skip` in `<name>.toml`. Copy starter templates from [`examples/playbooks/`](../examples/playbooks/) (`hotel-planisphere/_site.toml`, `hotel-planisphere/reserve.toml`, `hotel-planisphere/guests.sample.csv`, `internal-form/submit.toml`) into `.wiz-browser/playbooks/` (Git) or `~/.wiz-browser/playbooks/` (personal).
- **Teach a new site or playbook (`browser_playbook` / MCP prompt `teach_playbook`)**:
  - From an active session (`from_session`) or any finished record/run JSONL log (`from_log` — works for failed runs too):
    ```text
    browser_playbook(action: "save", id: "myservice/search", from_session: true)
    browser_playbook(action: "save", id: "myservice/search", from_log: "~/.wiz-browser/runs/.../run.jsonl")
    ```
  - From a live human demonstration in Chrome:
    - MCP clients: call `browser_playbook(action: "record_start", id: "myservice/search", url: "https://example.com")`, let the user operate Chrome, then call `browser_playbook(action: "record_stop", id: "myservice/search")` to stop and auto-distill a `draft`.
    - To record a demonstration in one blocking call, use `browser_playbook(action: "record", ..., save: true)`; it returns when Chrome is closed.
  - Trial a draft with `browser_do(playbook: "myservice/search", params: { q: "hello" }, allow_draft: true)`, review the TOML, then approve with `browser_playbook(action: "approve", id: "myservice/search")` (only after user confirmation).
- **Matching vs. domain boundary**: `domains` only enables automatic host matching (alongside local relative/`file://` path matching). To strictly block document navigations and redirects outside allowed hosts, explicitly set `allowed_domains = ["app.example.com"]` (see [Allowed domains](reference.md#allowed-domains)).
- **Migrating from 0.x `services/`**: 1.0 ignores legacy `services/` folders (`wiz-browser doctor` warns if found). Run `browser_playbook(action: "migrate", dry_run?, keep_approved?)` to convert `service.toml` into `<site>/_site.toml` and `runbooks/` + `checks/` into playbooks.
- **Automatic Site Memory**: wiz-browser automatically records successful transitions and Vision landmarks per page shape. Normal operation does not use them: Vision gets the landmarks when it looks for a control, and the transitions are only there for you to read (`browser_playbook(action: "memory")`). They are stored in `~/.wiz-browser/memory/<host>.json`; a local page opened inside a project goes to that project's `.wiz-browser/memory/`. A non-PII lesson the host passes with `lesson`（`browser_do` / `browser_session(action: "close")`） is only kept as a candidate: it becomes a site-profile fact when the user approves it with `browser_playbook(action: "approve", url, lesson)` (reject it with `browser_playbook(action: "memory", clear: true, url, lesson)`). Inspect or clear memory with `browser_playbook(action: "memory", host?, clear?)`.

---

## 3. Choosing a session & login strategy

| Mode | Persistence | Engines | Best for |
| --- | --- | --- | --- |
| Default (neither `profile` nor `auth`) | Deleted on `browser_session(action: "close")` / `close: true` | All | Public sites, clean-state tests |
| `profile: NAME` | Persistent wiz-browser Chrome profile | Chrome (`chrome`, `chrome:windows`) only | Daily signed-in workflows (`browser_session(action: "profile_login", name, url)`) |
| `auth: NAME` | Snapshot of cookies & localStorage (`browser_session(action: "auth_save", name)`) | All (including `headless-shell`) | Headless runs, `mode: "explore"` with a test account (cannot combine with `profile`) |

> **Privacy reminder:** Pages viewed while signed in (and viewport JPEGs on visual fallback, `visual_target`, `mode: "visual"`, or `visual:` checks) are sent to Jev (TypeSafe API). wiz-browser never connects to your everyday Chrome profile, and you always enter credentials directly in Chrome.

---

## 4. CLI (for people)

Browser operations are MCP tools only. The CLI has two commands:

```bash
wiz-browser doctor            # check Node, Chrome/WSL, API key, workspace
wiz-browser doctor --vision   # test Jev Vision box API connectivity
wiz-browser mcp               # start the MCP stdio server
```

For the MCP tools, exit codes, and environment variables, see [Reference](reference.md#commands).

---

## 5. Common pitfalls

| Symptom | Fix |
| --- | --- |
| Setup issue or unsure what is missing | Run `wiz-browser doctor` and follow its `fix:` lines |
| `TYPESAFE_API_KEY` is not set | Export it in your shell profile (`~/.bashrc`, `~/.zshrc`) and restart your coding agent; never put it in `.env` |
| `doctor --vision` fails | Confirm `TYPESAFE_API_KEY` is valid and `TYPESAFE_MODEL` (default `jev-1.16.0`) supports Vision |
| On WSL, Windows Chrome is not used | Enable `networkingMode=mirrored` in `%USERPROFILE%\.wslconfig`, run `wsl --shutdown`, and pass `WIZ_BROWSER_ENGINE=chrome:windows` ([WSL setup](reference.md#using-windows-chrome-from-wsl)) |
| Inside this repo, `npx -y wiz-browser@<version>` says `not found` | Run `npm run build && npm link`, or use `npx -y wiz-browser@latest` |
| Playbook is refused as `draft` | Trial with `allow_draft: true`; call `browser_playbook(action: "approve")` only after reviewing |
| Navigation refused by `allowed_domains` / `allow_domains` | Verify the host (and every SSO redirect host) is listed in `allowed_domains` or `allow_domains` |
| `browser_do` stops with `status: "stuck"` | Perform one surgical `browser_act(..., resume: true)` (or pass `note` to `browser_do`) |
| A run ended `uncertain` | Do not retry blindly — check the real page with `browser_read`, close with `browser_session(action: "close", status: "abandoned")`, and report |
