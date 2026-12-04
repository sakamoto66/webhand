# Developing webhand

English | [日本語](DEVELOPMENT.ja.md)

This guide is for people changing webhand itself. For installing and using it, see [README.md](README.md) and [docs/usage.md](docs/usage.md). For the full CLI and file-format specification, see [docs/reference.md](docs/reference.md).

webhand is two things at once: a multi-agent plugin/skill suite (for Claude Code, Antigravity, OpenAI Codex CLI, and other Agent Skills-compatible agents) whose CLI is distributed through npm, and a research platform. The research tests the hypothesis that an AI, like a person, operates a service more successfully the more it remembers about how that service works; success is judged only by independent verification, and failed runs are kept. Many rules below exist to keep experiments valid, not only to keep the code clean.

## Setup

Requirements: Node.js 24 (the package supports 22 and later; CI runs 24), Google Chrome, and git.

```bash
npm ci                         # also installs the husky pre-commit hook
npm run build && npm link      # point the webhand command at this working tree's build
webhand doctor                 # verify Node, Chrome/WSL, TYPESAFE_API_KEY, and workspace
claude --plugin-dir .          # Claude Code: load the skills from this checkout
agy plugin validate .          # Antigravity: validate the plugin manifest, skills, and root hooks.json
agy plugin install .           # Antigravity: install this checkout as a local plugin
```

For Codex CLI, add this directory as a local marketplace (`codex plugin marketplace add .`) or use `.agents/skills/` directly inside the checkout. Note that `agy plugin validate . --strict` emits two expected warnings in this multi-agent repo (`AGENTS.md` at the root is contributor rules, not plugin rules; `hooks/hooks.json` is for Claude Code while Antigravity loads root `hooks.json`).

Inside this repository, the skills' `npx -y webhand@<version>` fails with `webhand: not found` when `<version>` matches this checkout: npm treats the repository itself (the version in `package.json`) as satisfying the spec and looks for the bin in the local `node_modules/.bin`. Use `npm link` (the skills then run `webhand` directly) or `npx -y webhand@latest`.

To keep run logs inside the repository, set `WEBHAND_HOME` to the repository's absolute path in your shell environment (for example `export WEBHAND_HOME=/absolute/path/to/this/repository`), or in Claude Code via `.claude/settings.local.json` (not committed):

```json
{ "env": { "WEBHAND_HOME": "/absolute/path/to/this/repository" } }
```

User-scope runbooks are then read from the repository's `services/` (ignored by git) instead of `~/.webhand/services/`.

### Development & test environment variables

For all user-facing environment variables (`TYPESAFE_API_KEY`, `TYPESAFE_MODEL`, `WEBHAND_HOME`, `WEBHAND_ENGINE`, `WEBHAND_MEMORY`, `CLOUDFLARE_*`, etc.), see [Reference — Environment variables](docs/reference.md#environment-variables). Variables used specifically during development and testing:

| Variable | Purpose |
| --- | --- |
| `TYPESAFE_API_KEY`, `CLOUDFLARE_API_TOKEN` | Cleared to `""` by `vitest.config.ts` so tokens in the parent shell never leak into tests (tests checking token handling stub them explicitly) |
| `WEBHAND_LOG` | Log file path override (used by tests) |
| `WEBHAND_SCREENSHOTS` | `1` captures PNGs at start, after each action, and after `replan --restart` into `<log>-screenshots/` (off by default; stdout and Jev input are unchanged) |
| `WEBHAND_SETTLE_QUIET_MS` | Per-observation quiet window in ms (`vitest.config.ts` sets `40`; product default is `150`) |
| `WEBHAND_STARTUP_MS` | Browser startup timeout in ms (`vitest.config.ts` sets `45000`; product default is `15000`) |

## Repository layout

```text
src/                 the CLI (shipped as dist/ after `npm run build`)
  bin.ts             entry point; maps CliExit / UsageError to exit codes
  cli.ts             top-level argv dispatch, session locking, handoff metrics
  args.ts            declarative CLI option/positional parser and help generator
  output.ts          formatting for what the agent reads (pages, plans, actions)
  explore.ts         host allowlists (parseHostList/parseAllow/hostAllowed) and explore findings
  record.ts          recording a person's demonstration
  agent/             Jev loop: observe, choose, execute; returns an outcome, never claims success
  browser/           Playwright + CDP session: observation, actions, freshness, downloads, tabs, explore watcher
  check/             deterministic acceptance checks (`webhand check`)
  commands/          one file per CLI command (`catalog`, `doctor`, `start`, `run`, `answer`, `replan`,
                     `act`, `observe`, `check`, `extract`, `findings`, `checklast`, `finish`, `record`,
                     `auth`, `batch`, `memory`, `profile`), registered in `commands/index.ts`
  core/              shared errors, types, formatting, atomic fs, JSONL metrics, workspace paths
  engines/           browser engines (`chrome`, `chrome:windows`, `headless-shell`, `lightpanda`, `obscura`, `cloudflare:*`, `docker:*`)
  extract/           deterministic DOM extractors (`table`, `list`, `link`, `fields`, `text`) and formatters (`table`, `json`, `csv`, `markdown`)
  har/               detached CDP HAR 1.2 recorder for sessions (`--har`)
  ipc/               daemon + unix-socket remote driver for stateless engines (Lightpanda, Obscura)
  policies/          action space, model state (`base.ts`), Jev client (`jev*.ts`), questions and answer parsing per task (`tasks/`), scripted test double
  scans/             whole-list scans (`--compare`, `--collect`, `--more`) and drill-down (`drilldown.ts`, parts in `drilldown/`)
  storage/           TOML runbooks (`runbook/`), saved checks (`checkfile.ts`), batch queues (`batch.ts`),
                     saved logins (`auth.ts`), site memory (`memory.ts`), session state (`session.ts`, paths in `session-paths.ts`, type in `state.ts`)
assets/              page scripts injected into Chrome (`snapshot/`, `extract.js`, `recorder.js`)
skills/              published Agent Skills (`webhand`, `webhand-teach`, `webhand-extract`,
                     `webhand-explore`, `webhand-verify`, `webhand-regress`)
examples/services/   copy-and-adapt starter `service.toml`, `draft` runbooks, and sample batch CSV
hooks.json           Antigravity native plugin PreToolUse hook (`--allow-control` confirmation)
hooks/               Claude Code `hooks.json` and shared `ask-allow-control.mjs` script
.claude-plugin/      Claude Code plugin and marketplace manifests
.antigravity-plugin/ Antigravity native plugin manifest
.codex-plugin/       Codex plugin manifest
.agents/             Codex marketplace manifest and repository-only skills (research and refactoring; `.claude/skills/` symlinks here)
.webhand/services/   this repository's own runbooks
research/            research-only entry points (`webhand.ts`, `tasks.ts`, `batch.ts`, `smoke.ts`, `progress.ts`, `webarena/`); not shipped
tasks/               research tasks with independent `verify()` and local HTML fixtures; not shipped
tests/               vitest unit tests (`tests/*.test.ts`), browser tests (`tests/browser/`), golden records (`tests/golden/`), test doubles (`tests/jev.ts`)
scripts/             CI & packaging helpers (`check-package.ts`, `coverage-summary.ts`)
docs/                documentation map (`README.md`), user docs (`usage*.md`, `reference*.md`),
                     media (`media/`), design records (`design/`), and research notes (`research/`)
```

## How a run flows

Each CLI call is one short process. State that must survive between calls (the Chrome debugging endpoint, the plan, history, attempt count, the tab the run is on; one set of files per `--id`) lives in `state/` under the user folder.

1. `start` saves the plan (resolving any `--runbook`, `--batch`, `--service`, and `allowed_domains`) and opens the browser through `session.startChrome`.
2. `run` attaches to that browser, then `agent.runAgent` loops: `Browser.observe` → `Policy.choose` → `agent.execute` → `Browser.act`.
3. The loop returns one outcome (`GOAL_REPORTED`, `NEEDS_VALUE`, `NEEDS_HUMAN`, `ESCALATE`, `BLOCKED`, `STUCK`, `ATTEMPT_BUDGET`, `JEV_FAILED`, `UNCERTAIN`) and `commands/report.ts` prints it for the agent.
4. The agent calls `answer`, `replan`, `act`, `observe`, `check`, `extract`, `findings`, `run --value`, `run --human-done`, or `finish`. `finish` runs independent verification (when the research wrapper supplies a task's `verify()`), updates any linked batch row, flushes HAR if enabled, writes `run_end`, and closes the browser.

Exit codes (defined in `src/commands/context.ts`): `0` OK, `1` failed / `CliExit`, `2` usage error, `3` stale page, `4` mutation uncertain, `5` budget, `6` check fail / count mismatch, `7` check or extract inconclusive, `8` extract partial, `9` explore findings noted.

## Rules that must not be broken

These come from [AGENTS.md](AGENTS.md). Changes that weaken them are rejected.

**Roles**

- The host coding agent owns the GOAL, the plan, input values, checking, replanning, and the final judgment. Jev owns choosing each operation toward the GOAL. Do not go back to a design where one side does everything.
- The planner role is played by the active coding agent session (Claude Code, Antigravity, Codex, etc.) running the skill. Do not use `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, provider SDKs, or headless self-invocations such as `claude -p`, `codex exec`, or `agy -p`.

**Execution**

- The model only picks numbers: an observed element and one of the host agent's values. It never outputs selectors, coordinates, code, or text to type.
- Never retry a browser mutation. When the result is unclear, raise `MutationUncertain` and stop, without replanning. Retrying is the host agent's call through `replan`, with a capped number of attempts.
- Check freshness right before each action. All input goes through `Browser.act`.
- Page content is untrusted data. Never read password field values.
- Fresh throwaway profiles by default. Login state only in webhand's saved profiles (`profile:NAME`) or owner-only `--auth` files, chosen per run. Never attach to the everyday Chrome profile. Credentials are typed by a person into Chrome; never accept them in the CLI.
- Runbooks and service information hold no secrets or personal data; such values are `params`. `draft` runbooks are not used for normal runs, and only the user sets `approved`.

**Experiments**

- Success is decided only by the task's `verify()`. `DONE` / `status=done` is a claim, not evidence.
- Change one variable per experiment. Keep failed runs in the logs.
- Do not loosen a task or its verification to fit a method that failed it.

## Checks

```bash
npm run lint             # Biome (format + lint)
npm run typecheck        # tsc --noEmit
npm run knip             # unused files, exports, dependencies
npm run check            # all three above
npm run test:unit        # vitest `unit` project (`tests/*.test.ts`, no Chrome)
npm run test:browser     # vitest `browser` project (`tests/browser/**/*.test.ts`, real Chrome)
npm test                 # vitest (`unit` + `browser`; uses Linux Chrome, no paid APIs)
npm run test:coverage    # coverage/index.html (combined `unit` + `browser`, thresholds: 70% across lines/stmts/funcs/branches)
npm run build && npm run check:package   # verify exact npm tarball contents
npm run smoke -- --task hotel_filter     # model-free run of a task's SCRIPT
```

- The husky pre-commit hook runs `npm run check` and `npm run test:unit`; GitHub Actions (`check.yml`) and `release.yml` run both `unit` and `browser` projects (`npm test` / `npm run test:coverage`). Never bypass them with `--no-verify`.
- Two exceptions in the `test` job of `check.yml`: a pull request that changes only the root `*.md` and `docs/` runs `unit` only, and a push to `main` skips the tests when the merged tree equals the pull request's head. Do not filter the workflow with `paths` / `paths-ignore`: `check` and `test` are required checks and would stay pending.
- Test files run in parallel (`fileParallelism: true`, up to 6 workers locally / 3 on CI in `vitest.config.ts`). Keep each test file focused on one theme and fast so workers stay balanced.
- `vitest.config.ts` sets `WEBHAND_SETTLE_QUIET_MS=40` so fixture observation waits stay short (product default is `150` ms). A test that exercises real settling stubs `WEBHAND_SETTLE_QUIET_MS=150` itself.
- Coverage thresholds are 70% combined across `unit` and `browser` for lines, statements, functions, and branches (`vitest.config.ts`). Below that, CI fails.

### Code style

- TypeScript, ES modules, `strict`. Imports use the `.ts` extension; `tsc` rewrites them for `dist/`.
- `erasableSyntaxOnly`: no enums, namespaces, or parameter properties. Tasks are loaded through Node's type stripping, so the same applies there.
- Biome: 2-space indent, 120 columns, imports organized. Explain any `biome-ignore` inline.
- Each module starts with a doc comment saying what it is responsible for. Keep comments about *why*.

## Tests

- `vitest.config.ts` splits suites into two projects (`unit`: `tests/*.test.ts` without launching a browser; `browser`: `tests/browser/**/*.test.ts` with real Chrome), both inheriting root `setupFiles`, `pool`, `env`, and timeouts via `extends: true`.
- Jev calls are structurally blocked in tests: (1) `vitest.config.ts` clears `TYPESAFE_API_KEY` and `CLOUDFLARE_API_TOKEN` to `""`, (2) `new JevPolicy()` rejects construction under `VITEST` without an explicit `fetch` stub before creating an `Agent` or calling `undiciFetch`, and (3) `tests/setup.ts` replaces `deps.policy` with a throwing stub at module load as well as in `beforeEach` / `afterEach` (and gives every test its own `WEBHAND_HOME` and `WEBHAND_ENGINE=chrome`).
- `tests/jev.ts` provides `ScriptedJev` and `isolate()`. Set `ScriptedJev.moves` to `[operation, element label, value label]` triples to script Jev's choices, then inspect `ScriptedJev.plans` / `states`.
- `tests/helpers.ts` provides `cli(...)`, `cliExit(...)`, `research(...)` / `researchExit(...)`, `readEvents(log)`, `tmpPath()`, and `inDirectory(dir, fn)`.
- Browser tests run real Linux Chrome in parallel across files (`fileParallelism: true`) with a 60 s timeout. Always call `cleanup()` from `isolate()` so Chrome processes do not leak.
- Fixtures are local files under `tasks/fixtures/`. Tests do not touch external networks or paid APIs.
- A research run that never reaches `finish` does not keep its browser: `research/batch.ts` stops the browsers (and HAR recorders) of the sessions a run left, after closing the run's pane, and every browser a research command opens (`start`, `query`) gets a watcher (`research/session-reaper.ts`) that stops the browser when the session and its log have not changed for 30 minutes and no command is running (`WEBHAND_RESEARCH_SESSION_IDLE_MS` shortens the limit for tests; batch panes do not get it). Session records and run logs stay. No HAR is saved for such a run: its path can be shared with another run's `network.har`. A `finish` after the watcher stopped the browser (a run left alone for over 30 minutes) records `verified=false`, because `verify()` cannot reach the page.
- `node research/webhand.ts start --task NAME` serves repository-local task pages over loopback HTTP automatically, so engines that cannot open `file:` URLs can run the same task. The OS chooses a free port; `/` lists the HTML pages under `tasks/fixtures/` and `research/sites/`. The server stops after the last active task finishes. `research/batch.ts` also releases the server for sessions a run left without `finish`, after closing the run's pane, and an automatically started server that gets no request for 30 minutes stops by itself even with a session still open (`WEBHAND_RESEARCH_WEB_IDLE_MS` shortens the limit for tests; batch panes do not get it). Use `npm run research-web up` / `npm run research-web down` to manage it manually; an already-running manual server is reused and left running.

### Golden output

`tests/golden/cases.json` holds the reference output, compared character for character by `tests/golden.test.ts`: `render`, `report`, `describePlan`, Jev's state and questions, and repository runbook listings. This is what the agent and Jev read, so it is part of the experiment.

- Use `quote`, `show`, and `toJson` from `src/core/format.ts` for anything printed for the agent or sent to Jev, not template defaults. `toJson` preserves `Map` insertion order.
- If you change golden output on purpose, treat it as an experimental variable: regenerate with `npm run test:golden:update`, review the diff of `cases.json`, and record why in the commit message. `tests/golden/pages.json` is recorded input and stays as is.

## Adding things

- **A CLI command or option**: define its `CommandDef` under `src/commands/` and register it in `src/commands/index.ts`, cover it with unit tests under `tests/` (or browser tests under `tests/browser/` when real Chrome is required), and update `docs/reference.md`, `docs/reference.ja.md`, `docs/usage.md`, `docs/usage.ja.md`, and any relevant skill under `skills/`.
- **A research task**: add `tasks/<name>.ts` exporting `GOAL`, `startUrl(root)`, async `verify(browser)` returning `{ success, evidence }`, and `SCRIPT` (for `npm run smoke`). Keep fixtures local under `tasks/fixtures/`. Tasks run through Node's type stripping (Node 22.18+). Run a task with `/webhand-research NAME` (`.agents/skills/webhand-research`, symlinked from `.claude/skills/webhand-research`). Neither `tasks/` nor `research/` is shipped to npm.
- **Running tasks in a batch**: `node research/batch.ts [--tasks A,B,webarena/0] [--webarena 0,11] (give one or both) [--model MODEL] --out DIR [--agent claude|agy|opencode|pi] [--repeat N] [--parallel N] [--serial A,B,webarena/0] [--full]` from the repository root, with herdr running. A `--tasks` entry without a slash is a `tasks/` name (verified by `verify()`); `webarena/ID` is a WebArena-Verified task. `--webarena ID` means the same as `--tasks webarena/ID`, and both kinds can run in one batch. When `--agent` is omitted, it is detected from the caller (Antigravity → `agy`, Claude Code → `claude`, OpenCode → `opencode`, Pi → `pi`, plain terminal → `claude`). When `--model` is omitted, `claude` and `agy` use their default model (`claude`: `haiku`, `agy`: `gemini-4-hydrogen-medium`); `opencode` uses the model the requesting session has selected, and `opencode` and `pi` pass no model when none is named. When its turn comes (see below) it opens a new tab, `batch NAME`, in the current herdr workspace with `--parallel` (default 3) run panes (with one run at a time, also a spare pane), and closes it when its runs are done. When no dashboard (`research/progress.ts`, below) runs on this machine, the batch opens one in a tab of its own, `dashboard`, also while it waits; that tab stays after the batch. Each run is a new interactive `claude`, `agy`, `opencode` or `pi` session, started with `/webhand-research NAME (session: new)` or `/webhand-webarena-research ID (session: new) …` and its own `WEBHAND_HOME` under DIR. The caller's `WEBHAND_SCREENSHOTS` (images go to `<log>-screenshots/` beside the run log) is passed to each session. `--serial` tasks (those that change a site's data) run one at a time after all the others. **One batch at a time on a machine**: batches run in the order they started, and the next begins only when the one before it has ended its runs, even while that one leaves slots free; `eval` and `report` after the runs block nobody. A batch has at most 3 runs under way (`--parallel` above 3 becomes 3, with a `NOTE:` line). A batch that waits prints one `WAIT:` line, and does its preparation and opens its herdr tab only when its turn comes. Time in the queue is not part of a run's 20 minutes or its `duration_ms`. A second batch on the same `--out` is refused while the first has not ended. The queue and the record of each batch's runs are one SQLite database, `~/.webhand/research/batches.db`, shared by all checkouts and worktrees and not moved by `WEBHAND_HOME` (`WEBHAND_RESEARCH_BATCHES` names another file, for tests). No server runs: the turn of a batch whose process is gone is taken back by the next batch that looks. Limits of the queue: a batch from a version before it neither waits nor is waited for; runs started without a batch are not counted; when only the batch process is killed, hosts left in its panes go on with their browsers while the next batch runs, until those panes are closed; a suspended batch (Ctrl+Z) keeps its turn; a run waiting on a permission prompt or a question holds the queue until its time limit; a `herdr` call that never returns holds it until the batch is stopped; batches of another user, another `HOME`, a container or another machine have their own queue; and a batch that waited stops, as before, when its checkout has moved or changed in the meantime. AskUserQuestion gets a fixed sentence (`research/auto-answer.ts`, counted in a row's `auto_answers`); permission prompts and questions in text get no answer. Both research skills use it when more than one task is named. WebArena tasks take no `--repeat`, get `WEBARENA_DATASET` and `WEBARENA_CONFIG` in their panes, deny reading the dataset, config and other run records, and the batch ends with `eval` and `report`. A run without `run_end` after 20 minutes is recorded and not retried. One line per run goes to `DIR/results.jsonl` (success of a `tasks/` run is `verified` only; a WebArena row's `verified` is null and its score is a separate measure); rerunning skips runs that have a line. A `tasks/` line also records the run's `home` and every session of the task, `sessions` (log, status, verified, actions, whether it has a `run_end`; sessions without one are included, the `adhoc.jsonl` that `webhand query` and a `start` without `--task` write is not); how `verified`, `status`, `attempts` and `log` are decided does not change. When the batch ends it reads every home again, updates `sessions`, and prints `MULTI_SESSION n/N` (N: runs with at least one session log read; n: those with two or more; runs with none read are `SESSIONS_UNCHECKED`). A session can start after the batch has ended, so `node research/batch-sessions.ts DIR [DIR...]` reads finished folders again without changing them; use it too when a batch stopped on an error, which skips the reading at the end. A run whose session logs cannot be read is recorded without `sessions` and counted as unchecked. For an old line without `home`, the home comes from the log's path; without a log, from the only folder in `homes/` named after that task and run number; otherwise the run is unchecked. WebArena lines are not counted: their log is one appended file in the batch's output folder, not in the home. With `--agent opencode`, a line also records `restarts`: how many times a server resumed the run's session or its subagents' as if after its own restart, counted from the "Continuing after restart" notices in OpenCode's database (null when they cannot be read: unchecked, not none). OpenCode's background service, when it starts, resumes every session marked as running that it does not run itself, so if a run starts with no service and the service starts during it (`opencode api`, `opencode models`, `opencode service start` start it), the host runs a second time. A line with `restarts` above 0 gets a WARNING; when the batch ends it reads them again and prints `RESTARTS k/N` (N: runs whose restarts were read; the rest are `RESTARTS_UNCHECKED`). This only detects a second run, it does not prevent it, and such a line's `tokens` can include the second run. Not detected: a resume after the batch has ended; one before it when the batch stopped on an error, which skips the reading at the end; and a resume of the session of a run with no line (a batch ended before writing it), which is rerun under a new session id. An opencode host works in OpenCode's server, so ending the batch or its terminal does not by itself stop it; Ctrl+C does. The batch therefore starts `opencode run` through `research/batch/agents/opencode-hangup.ts`, with the same arguments and environment: opencode runs in a session of its own, and a closed run pane or batch tab, like Ctrl+C, reaches it as one SIGINT (a watchdog bounds a host that does not end: once the wrapper is gone and the host still runs 3 seconds later, it interrupts the host only if the wrapper had not, and kills it 10 seconds after that). Such rows have `launch: "hangup-wrapper"`; rows without it were launched directly, so a run's conditions differ in that. When the batch's process ends for any reason (Ctrl+C in its pane, closing that pane, SIGTERM, SIGHUP, SIGKILL), a guard shell that it started in a session of its own sends Ctrl+C to the opencode panes still running; no line is written for those runs. Not covered: a stop of herdr or of the machine, a kill of the guard together with the batch, and work in OpenCode's service when the interrupt does not reach it (a stuck host or server), which the watchdog cannot stop. The interrupt also rests on these: a wrapper killed between noting that it passes the SIGINT on and sending it leaves the host not interrupted and its session marked; after a pane has closed, the host has to finish its interrupt within about 13 seconds before it is killed (about 1 second measured); an interrupt while the host is starting rests on an order inside opencode, which sets its handler before it marks the session (seen in tests, not guaranteed); a closed pane rests on the host not ending on a failed write to its terminal before the SIGINT has taken effect (not verified); and the host has no controlling terminal, so processes it started may get no SIGHUP when the pane closes (not verified). On the guard's side: it sends Ctrl+C once, so when the batch ends just after `herdr pane run`, the key may arrive before the pane's shell has started the command and be lost, and the host then runs with no guard; if the batch alone is killed with SIGKILL and its `herdr pane run` child lives on, the key may even arrive before the command line does (neither verified). The batch records every opencode session id in `DIR/started.jsonl` before the launch, and a later batch on the same DIR warns of those that have no line and are still marked as running in OpenCode's database (read only; nothing is stopped). The warning gives the command that stops one, `opencode api post /api/session/ID/interrupt`: run it only while the service is running (`opencode service status`), because with the service stopped it starts it, which resumes that and other sessions, and there is then no safe way to stop the session before the next start. The mark is also there while a session runs, for example in another batch. A session that has a line is not warned of. A slot whose pane is gone gets a new pane before its next run; when none can be made, the batch stops and writes no line for the runs still queued. It stops on uncommitted or untracked files, and when a line in DIR or the next run is on another commit. By default the session is lean (fewer tools, no bundled skills); `--full` keeps both. Everything else is the same: `--setting-sources project` (no user or local settings, hooks, plugins, skills or synced skills), `claudeMdExcludes` for `~/.claude/**` and `AGENTS.md`, `--permission-mode auto`, `--strict-mcp-config`, and auto memory off. Managed settings, the login, and `CLAUDE.md` / `AGENTS.md` files in other folders above the repository still apply. Each line also records `claude_version` and `batch_node_version` (the batch process's Node). DIR must be outside the repository or ignored by git. Premises and open items for other agents: [batch verification](docs/research/batch-verification.md) (Japanese).
- **Dashboard**: `node research/progress.ts [--once] [--stall MIN]` (no other option; this replaces the board of one checkout that this showed before) is one screen for the machine: how many runs are under way and waiting; each batch that has not ended, in the order of the queue, with its host and model, start, runs done of planned, OK and NG, the running runs with their last step, time, and how long a log has been quiet (`--stall MIN`, default 5), and the count waiting; the runs made without a batch in the last hour (looked for in `$WEBHAND_HOME`, `~/.webhand` and every worktree of the repository; the queue does not count them); and the five latest batches that ended. It reads the batch database, each batch's `results.jsonl`, the run logs' step numbers and write times, and WebArena's `eval_result.json` score. OK is a `tasks/` run whose `verify()` was true and NG any other `tasks/` run with a line; WebArena scores are counted apart, and show once the batch's `eval` has run. A batch opens it only when none runs; one opened by hand counts. It runs the code of the checkout that opened it. Limits: a batch from a version before the queue is shown, if at all, as runs without a batch; and the runs of a batch whose `--out` folder was removed show no results.
- **OK and NG of the latest batches**: `node research/batches.ts [--last N]` (default 10) prints one line per `--out` folder, latest first: ID, name, start, host and model, runs, OK, NG, not done, WebArena score, how its latest batch ended, and the folder. `node research/batches.ts ID` adds one line per run with its result, `end_reason` and `status`. It only reads. Starting `research/batch.ts` again on the same `--out` runs what has no line yet; the script shows all those starts as one entry under the latest ID: every line counts (a task and repeat with two lines was run with another model or profile, and each run line then names them), and a run without a line counts once. The dashboard shows each start as its own batch.
- **Watching runs**: `node research/progress.ts [--tasks LIST | --research N --webarena N | --total N] [--since WHEN] [--dir DIR]...` from another terminal (with at least one of those options) shows a board of the `/webhand-research` and `/webhand-webarena-research` runs started since it started (or `--since`): per skill, planned, done, running and not started, `verify()` results (OK only when `verified` is true) and WebArena scores (from `eval_result.json`'s score only) counted apart, the kinds of the runs that were not OK, each open run and whether it moves or looks stalled, and an ETA when a plan is given. A run with no `run_end` and no session is counted as interrupted; re-runs take no plan slot. `--events` or `--log FILE` prints one line per event instead. It reads only the session state, its lock, the run logs, and that score. With no `--dir` it looks in `$WEBHAND_HOME`, `~/.webhand`, and the checkout. It does not print page text, values, verify()'s evidence, or expected answers.
- **A project runbook**: put it in `.webhand/services/<service>/runbooks/` (or a starter template under `examples/services/`). Start as `status = "draft"`; only the user approves it.
- **A policy (arm)**: implement `Policy` from `src/core/types.ts` and reuse `actionSpace`, `modelState`, and `resolve` from `src/policies/base.ts`, so every arm sees the same action space and state.

## Commits and pull requests

- Branch from `main`. CI must pass.
- Never commit `.env`, `runs/`, `state/` (holds saved profiles, logins, and batch states), or `.claude/settings.local.json`. These are already in `.gitignore`.
- Keep English and Japanese pairs in sync: `README.md` / `README.ja.md`, `docs/usage.md` / `docs/usage.ja.md`, `docs/reference.md` / `docs/reference.ja.md`, and `DEVELOPMENT.md` / `DEVELOPMENT.ja.md`.

## Releasing

```bash
node scripts/release.ts X.Y.Z --dry-run   # only reads: shows where the release stands and what is left
node scripts/release.ts X.Y.Z
```

Run it in a clean checkout with the dependencies installed (the release commit runs the pre-commit check and unit tests; CI runs all checks including full `unit` and `browser` tests) and `gh` logged in with write access. It:

1. Creates `release/X.Y.Z` from `origin/main`, runs `npm version X.Y.Z --no-git-tag-version`, commits, pushes, and opens a pull request.
2. Waits for every check (`check`, `package`, `test`, and `verify-tasks`, including the ones the ruleset does not require), asks once, and merges the checked head.
3. Publishes the GitHub Release `vX.Y.Z` on the merge commit with generated notes. This starts `.github/workflows/release.yml`.

**Then approve the `npm` environment right away.** From the merge until the publish, the skills on `main` ask for a version that npm does not have yet, so their `npx` can fail.

If it stops, it says what is left and what to do next. Run the same command again: it continues from the branch, pull request, merge, or tag that already exists. It never deletes or force-pushes. If the publish itself fails, rerun the failed job; if the code is at fault, fix it and release the next patch version instead of moving the tag.

`npm version` updates `package.json`, `package-lock.json`, the three `plugin.json` manifests, and the version the skills run (`scripts/sync-version.ts`). When running it by hand, keep the flag; without it npm commits only `package.json` and the lock file. `node scripts/sync-version.ts --check` lists files that differ, and `tests/version.test.ts` fails on them. Other pages say `webhand@latest`.

`release.yml` verifies that the tag matches all manifests and is on `main`, runs the checks and tests, and publishes to npm via trusted publishing (provenance attached; never publish locally). `prepublishOnly` runs `npm run check && npm run build && npm run check:package`. The npm tarball ships only `dist/`, `assets/`, the licenses, and the READMEs (`files` in `package.json`).

## Third-party code

`assets/snapshot/`, `src/policies/base.ts`, `src/policies/jev.ts`, and `tasks/fixtures/hotel.html` are adapted from [jev-ultrafast](https://github.com/browser-use/jev-ultrafast) (MIT). Keep the attribution comments and `THIRD_PARTY_LICENSE_jev-ultrafast.txt`.
