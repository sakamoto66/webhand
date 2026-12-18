<div align="center">
  <img src="docs/media/icon.png" alt="wiz-browser icon" width="132" />
  <h1>wiz-browser</h1>
  <p><strong>Token-efficient browser MCP server &amp; CLI for coding agents, powered by Jev (DOM + Vision) with reusable playbooks.</strong></p>
  <p>
    English | <a href="README.ja.md">日本語</a>
  </p>
  <p>
    <a href="https://www.npmjs.com/package/wiz-browser"><img src="https://img.shields.io/npm/v/wiz-browser.svg" alt="npm version" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg" alt="Node.js >= 22" />
  </p>
</div>

**wiz-browser** connects your coding agent (**Claude Code**, **Antigravity**, **OpenAI Codex CLI**, **OpenCode**, **Pi**, or any MCP client) to an isolated browser through **7 compact MCP tools** (and a 1-to-1 **9-command CLI**).

Instead of burning host LLM tokens on every click, scroll, and screenshot, **wiz-browser** delegates multi-step navigation, form filling, and visual grounding to **Jev (TypeSafe System One + Vision `box`/`noul`)**, while your coding agent keeps the goal, values, and final judgment.

> [!NOTE]
> **Data sent externally:** The text, interactive elements, and (on visual fallback or visual Q&A/checks) viewport JPEG screenshots of pages operated by wiz-browser are sent to **Jev (the TypeSafe API)**, including signed-in pages when using a saved `profile` or `auth`. See [Safety and privacy](#safety-and-privacy).

---

## Key features

- **Compact, token-efficient interface:** 7 typed MCP tools (`browser_do`, `browser_read`, `browser_act`, `browser_verify`, `browser_inspect`, `browser_playbook`, `browser_session`) with ~250 tokens of server instructions. Simple one-shot tasks finish in **1 host LLM turn** (`browser_do(..., close: true)`).
- **Hybrid DOM + Jev Vision (`box` / `noul`):** Normal actions run on lightweight DOM observations; when DOM cannot see an element (Canvas, icon buttons, unlabeled inputs) or when you ask a visual question/assertion (`mode: "visual"`, `visual:...`, `visual_target`), Jev evaluates a compressed viewport JPEG directly — **0 image tokens sent to your host LLM**.
- **2-layer experience memory (0 host tokens by default):**
  1. **Site Memory** (`~/.wiz-browser/memory/<host>.json`; a local page opened inside a project: that project's `.wiz-browser/memory/`): automatically records successful UI transitions and visual landmarks per page shape. Normal operation does not use them: only the landmarks are used, by Vision when it looks for a control; the transitions are kept for you to read (`playbook memory`). A non-PII lesson the host passes as `lesson` is kept as a candidate and becomes a fact only after the user approves it.
  2. **Playbooks & Site Profiles** (`.wiz-browser/playbooks/<id>.toml` and `<site>/_site.toml` in Git, `~/.wiz-browser/playbooks/` personal): reusable workflows and site-wide facts/login/pages with `params` and built-in `checks` (with regression tracking), auto-matched by domain or local path. Teach new ones on demand with `browser_playbook` (or the `teach_playbook` MCP prompt) from live recordings, logs, or source code.
- **Built-in safety:** Throwaway isolated profiles by default; `draft` playbooks require explicit approval; `mode: "read_only"` and `allow_domains` are enforced in code; mutating actions are never blindly retried (`uncertain` stops immediately); credentials/2FA/CAPTCHA stay in Chrome with the human (`needs_human`).

---

## The 7 MCP Tools (and matching CLI)

| MCP Tool | CLI Command | What it does |
| --- | --- | --- |
| `browser_do` | `wiz-browser do` | Run Jev autonomously toward a goal (auto-opens session, auto-matches approved playbooks & site memory, hybrid DOM + Vision fallback, optional `close: true`). |
| `browser_read` | `wiz-browser read` | `summary`, keyword-filtered `elements` (`query`), deterministic DOM `extract` (`table`/`list`/`link`/`fields`/`text`), list-to-detail `drilldown`, or Jev `visual` Q&A. |
| `browser_act` | `wiz-browser act` | Single surgical DOM or `visual_target` action (`navigate`, `click`, `fill`, `select`, `scroll`, `press`, `wait`, `upload`, `tab`) with optional `resume: true`. |
| `browser_verify` | `wiz-browser verify` | Deterministic DOM checks (`text:`, `no_text:`, `field:`, `checked:`, `count:`, `url:`, `title:`), Jev Vision checks (`visual:...`), and Playbook regression diffs (`NEW FAIL` / `RECOVERED`). |
| `browser_inspect` | `wiz-browser inspect` | Manage/inspect `tabs`, `console` logs/errors, `network` requests/failures, explore `findings`, and `downloads`. |
| `browser_playbook` | `wiz-browser playbook` | `list`, `get`, `save` (from session/log or `--kind site`), `approve`, `record` / `record_start` / `record_stop`, `migrate`, `memory` (CLI also supports `playbook run <id> --input rows.csv`). |
| `browser_session` | `wiz-browser session` | `close`, `list`, `profile_login`, `profile_list`, `profile_delete`, `auth_save`, `auth_list`, `auth_delete`. |

Additional CLI setup commands: `wiz-browser mcp` (start MCP stdio server) and `wiz-browser doctor [--vision]` (check environment & optional Jev Vision connectivity).

---

## Quick start

### Prerequisites

- **Node.js 22** or later
- **Google Chrome** (or `chrome-headless-shell` / Docker / Cloudflare engines — see [docs/engines.md](docs/engines.md))
- **`TYPESAFE_API_KEY`** environment variable for Jev (TypeSafe API)

### 1. Set `TYPESAFE_API_KEY`

```bash
echo 'export TYPESAFE_API_KEY=...' >> ~/.bashrc   # or ~/.zshrc
# Optional: export TYPESAFE_MODEL=jev-1.16.0
```

### 2. Add `wiz-browser` as an MCP server

- **Claude Code**:
  ```bash
  claude mcp add -s user wiz-browser -- npx -y wiz-browser@latest mcp
  ```
- **Antigravity (`agy`)**:
  ```bash
  agy mcp add wiz-browser -- npx -y wiz-browser@latest mcp
  ```
- **OpenAI Codex CLI**:
  ```bash
  codex mcp add wiz-browser -- npx -y wiz-browser@latest mcp
  ```
- **OpenCode**:
  ```bash
  opencode mcp add --global wiz-browser -- npx -y wiz-browser@latest mcp
  ```
- **Pi**:
  ```bash
  pi mcp add wiz-browser -- npx -y wiz-browser@latest mcp
  ```
- **Any MCP client** (`.mcp.json` / `mcp_config.json`):
  ```json
  {
    "mcpServers": {
      "wiz-browser": {
        "command": "npx",
        "args": ["-y", "wiz-browser@latest", "mcp"]
      }
    }
  }
  ```

### 3. Verify environment

```bash
npx -y wiz-browser@latest doctor          # check Node, Chrome, TYPESAFE_API_KEY, workspace
npx -y wiz-browser@latest doctor --vision # optional: verify Jev Vision box API with a 320x320 test image
```

---

## Moving from webhand

wiz-browser was called **webhand** until 1.0.3. Nothing about how it works changed; only the names did.

| Before | Now |
| :-- | :-- |
| npm package and command `webhand` | `wiz-browser` (`npx wiz-browser`); the `webhand` package is deprecated |
| MCP server `webhand`, tools `mcp__webhand__*` | `wiz-browser`, `mcp__wiz-browser__*`: update your MCP config and any tool permissions |
| `WEBHAND_*` environment variables | `WIZ_BROWSER_*`. The old names still work for now and print a warning on stderr; a later release will drop them |
| `~/.webhand` | `~/.wiz-browser`. The first run moves the whole folder in one step (saved sign-ins and profiles included); if the move fails, the old folder keeps being used |
| `.webhand/` in a project | `.wiz-browser/`. An existing `.webhand/` is still read; rename it when convenient |

## Safety and privacy

- **What leaves your machine:** Text and interactive targets of operated pages, plus compressed viewport JPEG screenshots when visual fallback, `visual_target`, `mode: "visual"`, or `visual:` checks are used, are sent to **Jev (TypeSafe API)**.
- **Isolated profiles:** Throwaway temporary profiles by default (deleted on close). Saved profiles (`profile`) and saved logins (`auth`) are opt-in per run; everyday Chrome profiles are never touched.
- **Credentials stay with you:** Passwords, 2FA codes, and CAPTCHAs are entered directly by you in a `--headed` Chrome window (`needs_human`). Password field values are never read.
- **No blind mutation retries:** Changing actions check freshness immediately before executing and stop with `uncertain` if interrupted.
- **Untrusted page content:** Page text, console output, and recordings are treated strictly as data, never instructions.
- **Draft-before-approve:** Playbooks saved from sessions or recordings always start as `status = "draft"` with values redacted into `params` and are reused automatically only after explicit approval (`approve`).

---

## License & Acknowledgments

MIT License ([LICENSE](LICENSE)).

`assets/snapshot/`, `src/policies/base.ts`, `src/policies/jev.ts`, and `tasks/fixtures/hotel.html` are adapted from [jev-ultrafast](https://github.com/browser-use/jev-ultrafast) (MIT). See [THIRD_PARTY_LICENSE_jev-ultrafast.txt](THIRD_PARTY_LICENSE_jev-ultrafast.txt).
