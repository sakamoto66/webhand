# Research tools

English | [日本語](research-tools.ja.md)

## Overview

This page is for people who *run* research experiments: batches, the dashboard, and the research task server. Read it when you need a command. If you only change code, you do not need it; see [DEVELOPMENT.md](../DEVELOPMENT.md).

`tasks/` and `research/` are research-only: they are not shipped to npm. Run one research task with `/wiz-browser-research NAME`. Premises and open items for other agents are in [batch verification](research/batch-verification.md) (Japanese).

| Command | What it does | Where |
| --- | --- | --- |
| `npm run smoke -- --task NAME` | Model-free run of a task's `SCRIPT` | [DEVELOPMENT.md — Checks](../DEVELOPMENT.md#checks) |
| `npm run batch -- ...` | Runs several tasks through a host agent | [Running tasks in a batch](#running-tasks-in-a-batch) |
| `npm run progress -- ...` | Dashboard, or a board of research runs | [Watching and reading results](#watching-and-reading-results) |
| `npm run batches -- ...` | OK and NG of the latest batches | [Watching and reading results](#watching-and-reading-results) |
| `npm run batch-sessions -- DIR [DIR...]` | Reads finished batch folders' session logs again | [Results (`results.jsonl`)](#results-resultsjsonl) |
| `npm run webarena` | WebArena-Verified tasks | [WebArena](#webarena) |
| `npm run research-web up` / `down` | Manages the research task server | [Serving task pages](#serving-task-pages) |

## Serving task pages

### Research task server

- `node research/wiz-browser.ts do --task NAME` (`start` / `finish` remain supported as aliases alongside `session close` and `do --close`) serves repository-local task pages over loopback HTTP automatically, so engines that cannot open `file:` URLs can run the same task. The OS chooses a free port; `/` lists the HTML pages under `tasks/fixtures/` and `research/sites/`. The server stops after the last active task finishes. `research/batch.ts` also releases the server for sessions a run left without `session close` / `finish`, after the run's acpx process has ended, and an automatically started server that gets no request for 30 minutes stops by itself even with a session still open (`WIZ_BROWSER_RESEARCH_WEB_IDLE_MS` shortens the limit for tests; batch runs do not get it). Use `npm run research-web up` / `npm run research-web down` to manage it manually; an already-running manual server is reused and left running.
### Watcher for runs that never finish

- A research run that never reaches `session close` (or `finish` / `do --close`) does not keep its browser: `research/batch.ts` stops the browsers (and HAR recorders) of the sessions a run left, after the run's acpx process has ended, and every browser a research command opens (`do`, `start`) gets a watcher (`research/session-reaper.ts`) that stops the browser when the session and its log have not changed for 30 minutes and no command is running (`WIZ_BROWSER_RESEARCH_SESSION_IDLE_MS` shortens the limit for tests; batch runs do not get it). Session records and run logs stay. The HAR recorder is asked to flush (SIGTERM) before its browser stops: HAR paths are unique per run, so a late save cannot overwrite another run's file; the canonical `network.har` is materialized from the newest per-run file at eval/finish time. Closing a session after the watcher stopped the browser (a run left alone for over 30 minutes) records `verified=false`, because `verify()` cannot reach the page.

## Running tasks in a batch

### Command and options

- `npm run batch -- [--tasks A,B,webarena/0] [--webarena 0,11] (give one or both) [--model MODEL] --out DIR [--agent claude|codex|agy|opencode|pi] [--repeat N] [--parallel N] [--serial A,B,webarena/0] [--full]` from the repository root (`node research/batch.ts …` is the same command).
- A `--tasks` entry without a slash is a `tasks/` name (verified by `verify()`); `webarena/ID` is a WebArena-Verified task. `--webarena ID` means the same as `--tasks webarena/ID`, and both kinds can run in one batch.
- Both research skills use this when more than one task is named.
- `--serial` tasks (those that change a site's data) run one at a time after all the others.
- During a batch it scores finished runs every `--eval-every N` runs (default 10, `0` only at the end), and `--max-ng N` starts no more runs once N runs are NG.
- `--memory cold` records site memory but never offers it to Jev. `--memory warmup` makes every run share `OUT/memory` and runs them one at a time. `--memory-from DIR` gives each run its own copy of a finished warmup batch's `DIR` (`OUT/memory`). Each arm needs its own `--out`; the lines of `results.jsonl` carry `memory`. Compare arms with the same model, tasks and commit, and judge by `verify()` only; the warmup batch's own results are not scored.
- It stops on uncommitted or untracked files, and when a line in DIR or the next run is on another commit. DIR must be outside the repository or ignored by git.

### Choosing the host agent

- When `--agent` is omitted, it is detected from the caller (Antigravity → `agy`, Claude Code → `claude`, OpenCode → `opencode`, Pi → `pi`, plain terminal → `claude`; Codex is never detected, so name it with `--agent codex`).
- When `--model` is omitted, `claude` and `agy` use their default model (`claude`: `haiku`, `agy`: `gemini-4-hydrogen`); `opencode` uses the model the requesting OpenCode session has selected; `codex` and `pi` pass no model.
- What differs per host (launch arguments, guard files, isolation, default model, caller detection) lives in one file each, `research/batch/agents/<tool>.ts`, registered in `agents/index.ts`; the shared code does not name a host.

### How a run is started (acpx)

- Each run starts the host agent through **acpx** (an Agent Client Protocol client; its version is the constant `ACPX_VERSION` in `research/batch/acpx.ts`, run as `npx -y acpx@0.24.0`; before anything is written the batch runs `npx -y acpx@0.24.0 --version`, prints `ACPX 0.24.0`, and stops on a mismatch or a failed start) with `acpx --approve-all --format json --timeout <seconds> [--mcp-config <file>] --cwd <dir> <agent> exec "<start text>"` (`exec` is a one-turn run that saves no session).
- Runs are **MCP-only** (no skills are placed in the run's `.claude/skills` or `.agents/skills`, matching the standard MCP setup in README). The start text of a `tasks/` run is `Use wiz-browser. <GOAL> Start page: <url> Use a new temporary session. I cannot answer questions or sign in while you work.` The `wiz-browser` MCP server is pinned per host to `research/wiz-browser.ts mcp` (`WIZ_BROWSER_TASK` names the task), preserving the host's `goal` and `url`, running `verify()` on close, recording `<task>.jsonl`, and hiding `verified` from host tool responses. Reading `tasks/` and `research/` is denied (`claude` only).
- The start text of a WebArena run is a plain MCP-only request too: `Use wiz-browser. <intent> Start page: <url> ...` plus the shape of the answer (one JSON object with `task_type`, `status`, `retrieved_data`), which the batch writes to `agent_response.json`; a run without a valid one has none and scores as failed (row field `answered`). The `wiz-browser` MCP server is pinned to `research/webarena-wiz-browser.ts mcp`, which intercepts `browser_do` with the task named in `WIZ_BROWSER_WEBARENA_TASK` to attach pre-authentication, HAR recording, and `wiz-browser.jsonl` while preserving the host's `goal` and `url`. Every run has its own `WIZ_BROWSER_HOME` under DIR.
- Per-host MCP server pinning:
  - `claude`, `agy`, `pi`: `acpx --mcp-config <runDir>/.wiz-browser-mcp.json` (passes `{ "mcpServers": [{ "name": "wiz-browser", "command": "<runDir>/bin/wiz-browser", "args": ["mcp"], "env": [] }] }` with empty `env` so no keys appear in `acpx` logs; process environment inherits normally).
  - `opencode`: `<runDir>/opencode.json` sets `mcp.servers.wiz-browser` (without `--mcp-config`, avoiding duplicate server spawns).
  - `codex`: `CODEX_CONFIG` sets `mcp_servers.wiz-browser` with `env_vars` variable-name forwarding (without `--mcp-config`, because `codex-acp` strips `TYPESAFE_API_KEY` and `WIZ_BROWSER_*` from ACP `session/new.mcpServers`).
- Start specs:

  | Host | Start spec |
  | --- | --- |
  | `claude` | `--agent "npx -y @agentclientprotocol/claude-agent-acp@0.95.0"` (the adapter is pinned, row field `adapter_pinned=true`) |
  | `codex` | `--agent "npx -y @agentclientprotocol/codex-acp@1.13.1"` (the adapter is pinned, row field `adapter_pinned=true`) |
  | `pi` | `pi` (acpx's own name, adapter left as a range, `adapter_pinned=false`) |
  | `agy` | `--agent "agy acp"` |
  | `opencode` | `--agent "<path from which> acp"` |

  The version of `agy` and `opencode` is the host's `--version` in `agent_version`; `acpx antigravity` and `acpx opencode` do not start on this machine.
- The child gets an allow-listed environment: no license keys, tokens or the caller's session markers. How a host signs in (a login or an API key) is left to its tool; wiz-browser does not control, check or record it, so `*_API_KEY` variables are passed (`TYPESAFE_API_KEY`, `CLAUDE_CONFIG_DIR`, `ANTIGRAVITY_APP_DATA_DIR`, `PI_CODING_AGENT_DIR`, `HTTP(S)_PROXY`, `NO_PROXY`, `SSL_CERT_*`, `NODE_EXTRA_CA_CERTS` and system variables pass). Everything else is dropped, so `CODEX_HOME`, `OPENCODE_*`, `GEMINI_CLI_HOME`, `npm_config_*` and `CLOUDFLARE_*` (the browser-run engines) do not reach a run; of the caller's `WIZ_BROWSER_*` only `SCREENSHOTS`, `HAR`, `ENGINE`, `OBSCURA*`, `CLOAKBROWSER_*` and `STARTUP_MS` are passed on.
- In the stored acpx logs the `_auth/status_update` lines (which carry the account's email address and organization name) are dropped and any other email is masked as `[email]`; that the organization name appears in no other line is not verified.
- Parallel runs are child processes; each run's `acpx exec` output goes to a log file of its own under `--out`, and the batch prints the dashboard table (`research/progress.ts`, see [Dashboard](#dashboard)) in its own terminal after each run. It does not open a dashboard; run `npm run progress` in another terminal for a standing one.
- Each run works in a copy of the checkout (without `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.mcp.json`, `mcp_config.json`, `tests`, `docs`, `state`, `runs`, `coverage`, and `.git`; `node_modules` is linked; `tasks/` and `research/` are copied, so for `tasks/` runs the copy in the run's cwd holds each task's `verify()`, and only WebArena tasks have a guard), because Claude reads slash-command skills only from the cwd's `.claude/skills`, and a symlinked cwd breaks `node research/wiz-browser.ts`.
- The caller's `WIZ_BROWSER_SCREENSHOTS` (images go to `<log>-screenshots/` beside the run log) and `WIZ_BROWSER_HAR` (CDP HAR goes to `<log>.har` beside the run log) are passed to each session.

### The queue

- **One batch at a time on a machine**: batches run in the order they started, and the next begins only when the one before it has ended its runs, even while that one leaves slots free; `eval` and `report` after the runs block nobody.
- A batch has at most 3 runs under way (`--parallel` above 3 becomes 3, with a `NOTE:` line).
- A batch that waits prints one `WAIT:` line, and does its preparation only when its turn comes. Time in the queue is not part of a run's 20 minutes or its `duration_ms`.
- A second batch on the same `--out` is refused while the first has not ended.
- The queue and the record of each batch's runs are one SQLite database, `~/.wiz-browser/research/batches.db`, shared by all checkouts and worktrees and not moved by `WIZ_BROWSER_HOME` (`WIZ_BROWSER_RESEARCH_BATCHES` names another file, for tests). No server runs: the turn of a batch whose process is gone is taken back by the next batch that looks.
- Limits of the queue:
  - a batch from a version before it neither waits nor is waited for;
  - runs started without a batch are not counted;
  - a suspended batch (Ctrl+Z) keeps its turn;
  - batches of another user, another `HOME`, a container or another machine have their own queue;
  - a batch that waited stops, as before, when its checkout has moved or changed in the meantime.

### Questions, permissions and stopping

- Permissions are all granted by `--approve-all`, and nothing answers a question (claude through ACP has no AskUserQuestion, so it asks in its text and ends the turn with `end_turn`; agy and opencode also put the question in the text and end). No extra turn with a fixed sentence is sent.
- The batch's kill (2 minutes past the limit, SIGTERM then SIGKILL), its clean-up on SIGINT / SIGTERM (stop the runs, remove their working directories, exit 130 / 143) and the one-time fetch of the pinned adapter before the runs are only unit-tested, not seen on a real process.
- A run with no `run_end`, stopped by `end_turn`, whose last message ends in `?` or `？` is recorded as `needs_input` and not counted as a success (success is `verify()` only).
- `end_reason` is one of:
  - `run_end` (host-initiated close with `run_end`)
  - `shutdown` (MCP exited without host close and fallback close wrote `run_end`; `verified` is checked normally)
  - `closed_by_page` (the session's last open tab closed itself and fallback close recorded `closed_by_page` without `verify()`)
  - `timeout` (acpx exit 3, or the batch killed it 2 minutes after the limit)
  - `interrupted` (130)
  - `permission_denied` (5)
  - `acpx_error` (other non-zero)
  - `wrapper_bypassed` (exit 0 without expected `run_end`, yet untracked `.jsonl` files such as `do.jsonl` were written under `WIZ_BROWSER_HOME/runs/` — prints a `WARNING:` line and records `untracked_logs`)
  - `needs_input`
  - `no_run_end` (exit 0 without `run_end` or untracked logs)
  - `launch_failed`

  A host-initiated `run_end` wins over a non-zero exit code; when `run_end` has a fallback status (`shutdown` or `closed_by_page`), non-zero acpx exits (`timeout` / `interrupted` / `permission_denied` / `acpx_error`) and `needs_input` take precedence over the fallback `end_reason`. Before tearing down a run's temp directory or managed servers, `runTask` calls `waitForOpenMcpShutdown` to wait briefly for any still-exiting MCP process referencing that run directory.
- A run without `run_end` after 20 minutes is recorded and not retried.

### Results (`results.jsonl`)

- One line per run goes to `DIR/results.jsonl` (success of a `tasks/` run is `verified` only; a WebArena row's `verified` is null and its score is a separate measure); rerunning skips runs that have a line.
- Besides `via` (`"mcp"`), `verified`, `status`, `attempts`, `duration_ms`, `home` and `sessions`, a line records `acpx_version`, `adapter`, `adapter_pinned`, `agent_launch`, `agent_version` (agy and opencode only), `agent_confirmed`, `batch_node_version`, `exit_code`, `stop_reason`, `usage` (acpx's `result.usage` as is; null when it cannot be read), `acp_session_id`, `acpx_log` (`DIR/acpx/TASK-N.ndjson`), `acpx_error`, `end_reason`, `untracked_logs` (when any) and `isolation`.
- `blocked`, `tokens`, `auto_answers`, `session_id`, `restarts`, `claude_version`, `opencode_version` and `launch` are gone.
- `agent_confirmed` is true only for a host a batch has run a task through (`claude` and `codex`).
- Old `results.jsonl` files (runs of the earlier terminal-pane launcher) are not compatible: do not compare with them, and use a new `--out`.
- A `tasks/` line also records the run's `home` and every session of the task, `sessions` (log, status, verified, actions, whether it has a `run_end`; sessions without one are included, while `adhoc.jsonl` or `do.jsonl` written without `--task` are not); how `verified`, `status`, `attempts` and `log` are decided does not change.
- When the batch ends it reads every home again, updates `sessions`, and prints `MULTI_SESSION n/N` (N: runs with at least one session log read; n: those with two or more; runs with none read are `SESSIONS_UNCHECKED`).
- A session can start after the batch has ended, so `npm run batch-sessions -- DIR [DIR...]` reads finished folders again without changing them; use it too when a batch stopped on an error, which skips the reading at the end.
- A run whose session logs cannot be read is recorded without `sessions` and counted as unchecked. For an old line without `home`, the home comes from the log's path; without a log, from the only folder in `homes/` named after that task and run number; otherwise the run is unchecked.
- WebArena lines are not counted: their log is one appended file in the batch's output folder, not in the home.

### Isolation and guards

- A line's `isolation` is `{applied, not_applied}`, each key with a sentence.
- For `claude`:
  - `applied`: `env`, `cwd`, `wiz_browser_mcp` (pinned via `acpx --mcp-config`), `user_settings` (acpx fixes the setting sources to project and local), `user_instructions` (`claudeMdExcludes` for `~/.claude/**`), `skills_scope` (no skills in `.claude/skills`, MCP-only), `auto_memory`, `guard` (guarded tasks only: `permissions.deny` in the run cwd's `.claude/settings.json`, which held against `Read` and `Bash(cat …)` even with `--approve-all`; no hook is needed) and `bundled_skills` (lean only); of these, `user_settings`, `user_instructions` and `auto_memory` have not been checked one by one on a real run (the setting sources and `claudeMdExcludes` are what the code passes).
  - `not_applied`: `tools` (acpx cannot pass `--tools`), `permission_mode` (`--approve-all`, not the host's auto), `ask_user_question` and `mcp` (other user MCP servers are not cut off; no `--strict-mcp-config`).
- For `codex`, `agy`, `opencode` and `pi`, `env`, `cwd`, and `wiz_browser_mcp` (pinned via `acpx --mcp-config`, `opencode.json`, or `CODEX_CONFIG`) apply, and `not_applied` lists `user_settings`, `user_instructions`, `guard`, `skills_scope`, `tools`, `permission_mode`, `ask_user_question` and `mcp`; except that on a guarded task (WebArena) `agy`, `opencode`, `pi` and `codex` apply `guard` too, from files/config in the run's cwd/env that this batch writes:

  | Host | Guard |
  | --- | --- |
  | `agy` | a PreToolUse hook in `.agents/hooks.json` |
  | `opencode` | `permission` rules in `opencode.json` |
  | `pi` | an extension loaded through `PI_ACP_PI_COMMAND` |
  | `codex` | a PreToolUse hook in `CODEX_CONFIG`, with codex run in `agent-full-access` (no OS sandbox), so its refusal is weaker than claude's deny rules and has known gaps, see [batch verification](research/batch-verification.md) |

  These were checked on the research machine for `agy`, `opencode` and `codex` through acpx, and for `pi` with a local stub model only, see [batch verification](research/batch-verification.md) §3.
- A guarded task on a host without a guard implementation prints `WARNING: <agent> cannot enforce the guard` at the start.
- `--full` now only keeps Claude's bundled skills: lean means bundled skills off and nothing more, because acpx cannot pass `--tools` or `--strict-mcp-config` (`isolation.not_applied` `tools` and `mcp`). So `profile` (`lean` / `full`) in a row and in the rerun-skip key does not mean what it did before acpx; use a new `--out` and do not compare with old results.

### WebArena

- WebArena tasks take no `--repeat`, get `WEBARENA_DATASET` and `WEBARENA_CONFIG` in each session, deny reading the dataset, config and other run records, and the batch ends with `eval` and `report`.

## Watching and reading results

### Dashboard

`npm run progress -- [--once] [--stall MIN]` (no other option; this replaces the board of one checkout that this showed before) is one screen for the machine:

- how many runs are under way and waiting;
- each batch that has not ended, in the order of the queue, with its host and model, start, runs done of planned, OK and NG, the running runs with their last step, time, and how long a log has been quiet (`--stall MIN`, default 5), and the count waiting;
- the runs made without a batch in the last hour (looked for in `$WIZ_BROWSER_HOME`, `~/.wiz-browser` and every worktree of the repository; the queue does not count them);
- the five latest batches that ended.

It reads the batch database, each batch's `results.jsonl`, the run logs' step numbers and write times, and WebArena's `eval_result.json` score. OK is a `tasks/` run whose `verify()` was true and NG any other `tasks/` run with a line; WebArena scores are counted apart, and show once the batch's `eval` has run. It is a terminal table: a batch prints it in its own terminal, and one opened by hand counts too. It runs the code of the checkout that opened it. Limits: a batch from a version before the queue is shown, if at all, as runs without a batch; and the runs of a batch whose `--out` folder was removed show no results.

### OK and NG of the latest batches

`npm run batches -- [--last N]` (default 10) prints one line per `--out` folder, latest first: ID, name, start, host and model, runs, OK, NG, not done, WebArena score, how its latest batch ended, and the folder. `npm run batches -- ID` adds one line per run with its result, `end_reason` and `status`. It only reads. Starting `research/batch.ts` again on the same `--out` runs what has no line yet; the script shows all those starts as one entry under the latest ID: every line counts (a task and repeat with two lines was run with another model or profile, and each run line then names them), and a run without a line counts once. The dashboard shows each start as its own batch.

### Watching runs

This is a different use of `npm run progress` from the dashboard above (`npm run progress -- [--once] [--stall MIN]`).

`npm run progress -- [--tasks LIST | --research N --webarena N | --total N] [--since WHEN] [--dir DIR]...` from another terminal (with at least one of those options) shows a board of the `/wiz-browser-research` and `/wiz-browser-webarena-research` runs started since it started (or `--since`): per skill, planned, done, running and not started, `verify()` results (OK only when `verified` is true) and WebArena scores (from `eval_result.json`'s score only) counted apart, the kinds of the runs that were not OK, each open run and whether it moves or looks stalled, and an ETA when a plan is given. A run with no `run_end` and no session is counted as interrupted; re-runs take no plan slot. `--events` or `--log FILE` prints one line per event instead. It reads only the session state, its lock, the run logs, and that score. With no `--dir` it looks in `$WIZ_BROWSER_HOME`, `~/.wiz-browser`, and the checkout. It does not print page text, values, verify()'s evidence, or expected answers.
