# wiz-browser Documentation

Documentation map for **wiz-browser 1.0** — organized by audience so you can jump straight to what you need.

> **Current user documentation** lives in [`README.md`](../README.md), [`usage.md`](usage.md), [`engines.md`](engines.md), [`reference.md`](reference.md), and [`examples/playbooks/`](../examples/playbooks/).
> Files under [`design/`](design/) and [`research/`](research/) are architectural design records and historical experiment/evaluation notes (in Japanese); for current capabilities, MCP tools, and CLI options, always refer to the user docs and reference.

---

## For users / ユーザー向け

| English | 日本語 | What it covers |
| --- | --- | --- |
| [README](../README.md) | [README.ja.md](../README.ja.md) | 1.0 overview, 7 MCP tools, hybrid DOM + Jev Vision, 2-layer experience memory, quick start, safety |
| [Usage guide](usage.md) | [利用ガイド](usage.ja.md) | Task-oriented workflows: DOM + Vision, extraction, verification & regression, exploration, playbooks, sessions & logins, troubleshooting |
| [Browsers](engines.md) | [ブラウザ](engines.ja.md) | Built-in Chrome, `browsers.json`, adding a browser with the skill, checking it with `doctor`, moving from 1.0 engine names |
| [`browsers.json`](browsers-json.md) | [`browsers.json` 仕様](browsers-json.ja.md) | Every key, type and rule of the browser definitions |
| [Reference](reference.md) | [リファレンス](reference.ja.md) | Complete specification: 7 MCP tools, exit codes (`0–9`), environment variables, Playbook TOML schema, Site Memory, Vision, engines, logs |
| [Starter playbooks](../examples/playbooks/) | [スターター Playbook](../examples/playbooks/) | Copy-and-adapt `draft` playbooks (`hotel-planisphere/reserve.toml`, `internal-form/submit.toml`) |

---

## For contributors / 開発者向け

| English | 日本語 | What it covers |
| --- | --- | --- |
| [DEVELOPMENT.md](../DEVELOPMENT.md) | [DEVELOPMENT.ja.md](../DEVELOPMENT.ja.md) | Contributor setup, modular codebase layout, tests, golden output, release workflow |
| [Research tools](research-tools.md) | [研究ツール](research-tools.ja.md) | Running research experiments: batches (`npm run batch`), dashboard, OK/NG of batches, research task server |
| [AGENTS.md](../AGENTS.md) | — | Non-negotiable execution, safety, and experiment rules for coding agents working in this repo |

---

## Design records / 設計記録 (`docs/design/`)

Architectural design records (exploratory notes and implemented design specs, in Japanese):

| Document | Topic |
| --- | --- |
| [design-shared-browser.md](design/design-shared-browser.md) | Exploratory design note on shared browser vs. per-session contexts (unimplemented; referenced by `research/shared.ts`) |
| [session-close-fallback.md](design/session-close-fallback.md) | MCP-exit fallback close (verify/HAR/memory/run_end), page self-close recording, and per-run HAR paths |

---

## Research & evaluation notes / 研究・評価記録 (`docs/research/`)

Experiment plans, capability models, and benchmark guides (Japanese):

| Document | Topic |
| --- | --- |
| [batch-verification.md](research/batch-verification.md) | Premises for batch runs of research tasks via `acpx`, per-host guards, and open items |
| [webarena-verified.md](research/webarena-verified.md) | Running WebArena-Verified benchmark tasks with HAR recording and offline grading |
| [capability-model.md](research/capability-model.md) | Capability layers (A–M), single-variable experiment matrix, and H/M/D experiment record |
| [benchmark-survey.md](research/benchmark-survey.md) | Survey of browser-agent benchmarks and grading reliability |
