<div align="center">
  <img src="docs/media/icon.png" alt="webhand icon" width="132" />
  <h1>webhand</h1>
  <p><strong>Token-efficient browser MCP server &amp; CLI for coding agents, powered by Jev (DOM + Vision) with reusable playbooks.</strong></p>
  <p>
    English | <a href="README.ja.md">日本語</a>
  </p>
  <p>
    <a href="https://www.npmjs.com/package/webhand"><img src="https://img.shields.io/npm/v/webhand.svg" alt="npm version" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg" alt="Node.js >= 22" />
  </p>
</div>

**webhand** connects your coding agent (**Claude Code**, **Antigravity**, **OpenAI Codex CLI**, **OpenCode**, **Pi**, or any MCP client) to an isolated browser through **7 compact MCP tools** (and a 1-to-1 **9-command CLI**).

Instead of burning host LLM tokens on every click, scroll, and screenshot, **webhand** delegates multi-step navigation, form filling, and visual grounding to **Jev (TypeSafe System One + Vision `box`/`noul`)**, while your coding agent keeps the goal, values, and final judgment.

> [!NOTE]
> **Data sent externally:** The text, interactive elements, and (on visual fallback or visual Q&A/checks) viewport JPEG screenshots of pages operated by webhand are sent to **Jev (the TypeSafe API)**, including signed-in pages when using a saved `profile` or `auth`. See [Safety and privacy](#safety-and-privacy).

---

## Key features

- **Compact, token-efficient interface:** 7 typed MCP tools (`browser_do`, `browser_read`, `browser_act`, `browser_verify`, `browser_inspect`, `browser_playbook`, `browser_session`) with ~250 tokens of server instructions. Simple one-shot tasks finish in **1 host LLM turn** (`browser_do(..., close: true)`).
- **Hybrid DOM + Jev Vision (`box` / `noul`):** Normal actions run on lightweight DOM observations; when DOM cannot see an element (Canvas, icon buttons, unlabeled inputs) or when you ask a visual question/assertion (`mode: "visual"`, `visual:...`, `visual_target`), Jev evaluates a compressed viewport JPEG directly — **0 image tokens sent to your host LLM**.
- **2-layer experience memory (0 host tokens by default):**
  1. **Site Memory** (`~/.webhand/memory/<host>.json`): automatically records successful UI transitions, non-PII operational lessons, and visual landmarks per page shape, injected directly into Jev.
  2. **Playbooks & Site Profiles** (`.webhand/playbooks/<id>.toml` and `<site>/_site.toml` in Git, `~/.webhand/playbooks/` personal): reusable workflows and site-wide facts/login/pages with `params` and built-in `checks` (with regression tracking), auto-matched by domain or local path. Teach new ones on demand with the `teach_playbook` MCP prompt (or optional `/webhand-teach` skill) from live recordings, logs, or source code.
- **Built-in safety:** Throwaway isolated profiles by default; `draft` playbooks require explicit approval; `mode: "read_only"` and `allow_domains` are enforced in code; mutating actions are never blindly retried (`uncertain` stops immediately); credentials/2FA/CAPTCHA stay in Chrome with the human (`needs_human`).

---

## The 7 MCP Tools (and matching CLI)

| MCP Tool | CLI Command | What it does |
| --- | --- | --- |
| `browser_do` | `webhand do` | Run Jev autonomously toward a goal (auto-opens session, auto-matches approved playbooks & site memory, hybrid DOM + Vision fallback, optional `close: true`). |
| `browser_read` | `webhand read` | `summary`, keyword-filtered `elements` (`query`), deterministic DOM `extract` (`table`/`list`/`link`/`fields`/`text`), list-to-detail `drilldown`, or Jev `visual` Q&A. |
| `browser_act` | `webhand act` | Single surgical DOM or `visual_target` action (`navigate`, `click`, `fill`, `select`, `scroll`, `press`, `wait`, `upload`, `tab`) with optional `resume: true`. |
| `browser_verify` | `webhand verify` | Deterministic DOM checks (`text:`, `no_text:`, `field:`, `checked:`, `count:`, `url:`, `title:`), Jev Vision checks (`visual:...`), and Playbook regression diffs (`NEW FAIL` / `RECOVERED`). |
| `browser_inspect` | `webhand inspect` | Manage/inspect `tabs`, `console` logs/errors, `network` requests/failures, explore `findings`, and `downloads`. |
| `browser_playbook` | `webhand playbook` | `list`, `get`, `save` (from session/log or `--kind site`), `approve`, `record` / `record_start` / `record_stop`, `migrate`, `memory` (CLI also supports `playbook run <id> --input rows.csv`). |
| `browser_session` | `webhand session` | `close`, `list`, `profile_login`, `profile_list`, `profile_delete`, `auth_save`, `auth_list`, `auth_delete`. |

Additional CLI setup commands: `webhand mcp` (start MCP stdio server) and `webhand doctor [--vision]` (check environment & optional Jev Vision connectivity).

---

## Quick start

### Prerequisites

- **Node.js 22** or later
- **Google Chrome** (or `chrome-headless-shell` / Docker / Cloudflare engines — see [docs/engines.md](docs/engines.md))
- **`TYPESAFE_API_KEY`** environment variable for Jev (TypeSafe API)

### 1. Set `TYPESAFE_API_KEY`

```bash
echo 'export TYPESAFE_API_KEY=...' >> ~/.bashrc   # or ~/.zshrc
# Optional: export TYPESAFE_MODEL=jev-latest
```

### 2. Add `webhand` as an MCP server

- **Claude Code**:
  ```bash
  claude mcp add -s user webhand -- npx -y webhand@latest mcp
  ```
- **Antigravity (`agy`)**:
  ```bash
  agy mcp add webhand -- npx -y webhand@latest mcp
  ```
- **OpenAI Codex CLI**:
  ```bash
  codex mcp add webhand -- npx -y webhand@latest mcp
  ```
- **OpenCode**:
  ```bash
  opencode mcp add --global webhand -- npx -y webhand@latest mcp
  ```
- **Pi**:
  ```bash
  pi mcp add webhand -- npx -y webhand@latest mcp
  ```
- **Any MCP client** (`.mcp.json` / `mcp_config.json`):
  ```json
  {
    "mcpServers": {
      "webhand": {
        "command": "npx",
        "args": ["-y", "webhand@latest", "mcp"]
      }
    }
  }
  ```

> Optional (for CLI-only / Agent Skills usage without MCP): install the skills via `npx skills add sakamoto66/webhand`.

### 3. Verify environment

```bash
npx -y webhand@latest doctor          # check Node, Chrome, TYPESAFE_API_KEY, workspace
npx -y webhand@latest doctor --vision # optional: verify Jev Vision box API with a 320x320 test image
```

---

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
