# Developing webhand

English | [日本語](DEVELOPMENT.ja.md)

This guide is for people changing webhand itself. For installing and using it, see [README.md](README.md) and [docs/usage.md](docs/usage.md). For the full CLI and file-format specification, see [docs/reference.md](docs/reference.md).

webhand is two things at once: an MCP server and CLI distributed through npm (with optional Agent Skills for coding agents) and a research platform. The research tests the hypothesis that an AI, like a person, operates a service more successfully the more it remembers about how that service works; success is judged only by independent verification, and failed runs are kept. Many rules below exist to keep experiments valid, not only to keep the code clean.

## Setup

Everyone needs the following. Requirements: Node.js 24 (the package supports 22 and later; CI runs 24), Google Chrome, and git.

```bash
npm ci                         # also installs the husky pre-commit hook
npm run build && npm link      # point the webhand command at this working tree's build
webhand doctor                 # verify Node, Chrome/WSL, TYPESAFE_API_KEY, and workspace
```

The rest depends on your situation.

### To test local changes from an MCP client

`npx -y webhand@latest mcp` in [README.md](README.md#quick-start) downloads and runs the version published on npm, so it does not pick up unpublished local edits. After `npm run build && npm link`, point your agent's MCP configuration at the linked `webhand mcp` command:

```bash
claude mcp add -s user webhand -- webhand mcp     # Claude Code
agy mcp add webhand -- webhand mcp               # Antigravity (`agy`)
codex mcp add webhand -- webhand mcp             # OpenAI Codex CLI
opencode mcp add --global webhand -- webhand mcp # OpenCode
pi mcp add webhand -- webhand mcp                # Pi
```

- **Switching an existing registration & project-local scope**: Claude Code refuses to overwrite an existing server name, so remove the published entry first (`claude mcp remove -s user webhand`) before adding the local one (and reverse the two commands to switch back to `npx -y webhand@latest mcp`). To keep your global configuration on the published release and use your working tree only inside this repository, omit `-s user` / `--global` or pass a project scope (`claude mcp add -s local ...`, `opencode mcp add ...`, `pi mcp add -l ...`).
- **Applying edits (`src/`)**: Because `webhand mcp` is a long-lived stdio process, re-run `npm run build` after editing `src/` and reconnect (`/mcp`) or restart your coding agent. (On Node.js 24, pointing the MCP command at `node /absolute/path/to/repo/src/bin.ts mcp` skips `npm run build` between restarts.)
- `skills/` holds optional Agent Skills (also copied into benchmark runs by `research/batch.ts`). `.agents/skills/` holds repository-only skills (research and refactoring), not the distributed ones.

### If a skill's `npx` fails with `webhand: not found`

Inside this repository, the skills' `npx -y webhand@<version>` fails this way when `<version>` matches this checkout: npm treats the repository itself (the version in `package.json`) as satisfying the spec and looks for the bin in the local `node_modules/.bin`. Use `npm link` (the skills then run `webhand` directly) or `npx -y webhand@latest`.

### Optional: keep run logs in the repository

Without this, webhand uses `~/.webhand`. To keep run logs inside the repository, set `WEBHAND_HOME` to the repository's absolute path, either in your shell (`export WEBHAND_HOME=/absolute/path/to/this/repository`) or in Claude Code's `.claude/settings.local.json` (not committed):

```json
{ "env": { "WEBHAND_HOME": "/absolute/path/to/this/repository" } }
```

User-scope playbooks are then read from the repository's `playbooks/` (ignored by git) instead of `~/.webhand/playbooks/`.

## Repository layout

```text
src/                 the CLI (shipped as dist/ after `npm run build`)
  bin.ts             entry point; maps CliExit / UsageError to exit codes
  cli.ts             top-level argv dispatch, session locking, handoff metrics
  args.ts            declarative CLI option/positional parser and help generator
  output.ts          formatting for what the agent reads (pages, plans, actions)
  explore.ts         host allowlists (parseHostList/parseAllow/hostAllowed) and explore findings
  record.ts          recording a person's demonstration
  agent/             Jev loop: observe, choose, execute, vision fallback (`vision-fallback.ts`); returns an outcome, never claims success
  browser/           Playwright + CDP session: observation, actions, freshness, downloads, tabs (`tabs.ts`), telemetry (`telemetry.ts`), point inspection (`point.ts`), settle (`settle.ts`), launch/attach (`open.ts`), explore watcher
  check/             deterministic acceptance checks (`webhand verify`)
  commands/          one file per CLI command (`mcp`, `do`, `read`, `act`, `verify`, `inspect`, `playbook`, `session`, `doctor`), registered in `commands/index.ts`
  core/              shared errors, types, formatting, atomic fs, JSONL metrics, workspace paths
  engines/           browser engines (`chrome`, `chrome:windows`, `headless-shell`, `lightpanda`, `obscura`, `cloudflare:*`, `docker:*` with `docker-args.ts`)
  extract/           deterministic DOM extractors (`table`, `list`, `link`, `fields`, `text`) and formatters (`table`, `json`, `csv`, `markdown`)
  har/               detached CDP HAR 1.2 recorder for sessions (`--har`)
  ipc/               daemon + unix-socket remote driver for stateless engines (Lightpanda, Obscura)
  mcp/               stdio MCP server (`server.ts`), 7 tool schemas (`schemas.ts`), on-demand prompts (`prompts.ts`), dispatch & instructions (`tools.ts`), compact formatting (`format.ts`)
  policies/          action space, model state (`base.ts`), Jev client (`jev*.ts`), questions and answer parsing per task (`tasks/`, including `vision.ts`), scripted test double
  scans/             whole-list scans (`--compare`, `--collect`, `--more`) and drill-down (`drilldown.ts`, parts in `drilldown/`)
  service/           shared core verbs (`do.ts`, `do-session.ts`, `read.ts`, `act.ts`, `verify.ts`, `inspect.ts`, `playbook.ts`, `session.ts`, `runtime.ts`, `types.ts`, `types-ops.ts`) called by both MCP and CLI
  storage/           TOML playbooks & site profiles (`playbook.ts`, helpers in `playbook/`: `format.ts`, `distill.ts`, `migrate.ts`, `batch.ts`), saved logins (`auth.ts`), site memory (`memory.ts`, sanitizers in `memory-shape.ts`), session state (`session.ts`, paths in `session-paths.ts`, type in `state.ts`)
assets/              page scripts injected into Chrome (`snapshot/`, `extract.js`, `recorder.js`)
skills/              optional Agent Skills (`webhand`, `webhand-teach`)
examples/playbooks/  copy-and-adapt starter `draft` playbooks
.agents/             repository-only skills (research and refactoring; `.claude/skills/` symlinks here)
.webhand/playbooks/  project-shared playbooks
research/            research-only entry points (`webhand.ts`, `tasks.ts`, `batch.ts`, `batches.ts`, `batch-sessions.ts`, `smoke.ts`, `progress.ts`,
                     `web.ts`, `session-reaper.ts`, `webarena.ts`, `webarena/`, `batch/`, `sites/`); not shipped
tasks/               research tasks with independent `verify()` and local HTML fixtures; not shipped
tests/               vitest unit tests (`tests/*.test.ts`), browser tests (`tests/browser/`), golden records (`tests/golden/`), test doubles (`tests/jev.ts`)
scripts/             CI & packaging helpers (`check-package.ts`, `coverage-summary.ts`, `release.ts`, `sync-version.ts`)
docs/                documentation map (`README.md`), user docs (`usage*.md`, `reference*.md`),
                     media (`media/`), design records (`design/`), and research notes (`research/`)
```

## How a run flows

Each CLI call is one short process. State that must survive between calls (the Chrome debugging endpoint, the plan, history, attempt count, the tab the run is on; one set of files per `--id`) lives in `state/` under the user folder.

1. `browser_do` / `webhand do` auto-opens a session (resolving any matching approved playbook, site memory, and `allowed_domains`), launches the browser through `session.startChrome`, and runs `agent.runAgent` (`Browser.observe` → `Policy.choose` → optional `VisionFallback` → `agent.execute` → `Browser.act`).
2. The loop returns one outcome (`done`, `needs_value`, `needs_human`, `escalate`, `blocked`, `stuck`, `read_only`, `budget`, `jev_failed`, `uncertain`) as compact JSON. With `close: true` / `--close`, a `done` run closes immediately in one turn.
3. For multi-turn workflows, the agent calls `do` (with `--note` / `--value` / `--restart` / `--human-done`), `read`, `act`, `verify`, `inspect`, `playbook`, or `session close`. `session close` runs independent verification (when the research wrapper supplies a task's `verify()`), confirms site memory, flushes HAR if enabled, writes `run_end`, and closes the browser.

Exit codes (defined in `src/commands/context.ts`): `0` OK, `1` failed / `CliExit`, `2` usage error, `3` stale page, `4` mutation uncertain, `5` budget, `6` check fail / count mismatch, `7` check or extract inconclusive, `8` extract partial, `9` explore findings noted.

## Rules that must not be broken

These come from [AGENTS.md](AGENTS.md). Changes that weaken them are rejected.

**Roles**

- The host coding agent owns the GOAL, the plan, input values, checking, replanning, and the final judgment. Jev owns choosing each operation toward the GOAL. Do not go back to a design where one side does everything.
- The planner role is played by the active coding agent session (Claude Code, Antigravity, Codex, etc.) running the skill. webhand's own code does not call provider SDKs or headless self-invocations such as `claude -p`, `codex exec`, or `agy -p`. The one exception is research verification: `research/batch.ts` may start the host agent through `acpx`; how the host authenticates (login or API key) is left to the AI tool, and webhand does not control, check or record it. The distributed CLI and skills never do this.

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

## Making a change

### Code style

- TypeScript, ES modules, `strict`. Imports use the `.ts` extension; `tsc` rewrites them for `dist/`.
- `erasableSyntaxOnly`: no enums, namespaces, or parameter properties. Tasks are loaded through Node's type stripping, so the same applies there.
- Biome: 2-space indent, 120 columns, imports organized. Explain any `biome-ignore` inline.
- Each module starts with a doc comment saying what it is responsible for. Keep comments about *why*.

### Adding things

- **A CLI command or option**: define its `CommandDef` under `src/commands/` and register it in `src/commands/index.ts`, cover it with unit tests under `tests/` (or browser tests under `tests/browser/` when real Chrome is required), and update `docs/reference.md`, `docs/reference.ja.md`, `docs/usage.md`, `docs/usage.ja.md`, and any relevant skill under `skills/`.
- **A research task**: add `tasks/<name>.ts` exporting `GOAL`, `startUrl(root)`, async `verify(browser)` returning `{ success, evidence }`, and `SCRIPT` (for `npm run smoke`). Keep fixtures local under `tasks/fixtures/`. Tasks run through Node's type stripping (Node 22.18+). Run a task with `/webhand-research NAME` (`.agents/skills/webhand-research`, symlinked from `.claude/skills/webhand-research`). The host of a batch run is given a plain `/webhand` request with the task's GOAL and start URL, so what is measured is the `webhand` skill itself. Neither `tasks/` nor `research/` is shipped to npm.
- **Running research**: batches (`npm run batch`), the dashboard (`npm run progress`), the latest OK and NG (`npm run batches`), and watching runs are documented in [Research tools](docs/research-tools.md).
- **A project playbook or site profile**: put it in `.webhand/playbooks/` (`<site>/_site.toml` or `<site>/<name>.toml`, or adapt a starter template under `examples/playbooks/`). Start as `status = "draft"`; only the user approves it.
- **A policy (arm)**: implement `Policy` from `src/core/types.ts` and reuse `actionSpace`, `modelState`, and `resolve` from `src/policies/base.ts`, so every arm sees the same action space and state.

## Checks

```bash
npm run lint             # Biome (format + lint)
npm run typecheck        # tsc --noEmit
npm run knip             # unused files, exports, dependencies
npm run check            # all three above
npm run test:unit        # vitest `unit` project (`tests/*.test.ts`, no Chrome)
npm run test:browser     # vitest `browser` project (`tests/browser/**/*.test.ts`, real Chrome)
npm test                 # vitest (`unit` + `browser`; uses Linux Chrome, no paid APIs)
npm run test:coverage    # coverage/index.html (combined `unit` + `browser`; thresholds below)
npm run build && npm run check:package   # verify exact npm tarball contents
npm run smoke -- --task hotel_filter     # model-free run of a task's SCRIPT
npm run verify:tasks                     # the same for every task (`research/smoke.ts --all`)
```

- The husky pre-commit hook runs `npm run check` and `npm run test:unit`; GitHub Actions (`check.yml`) and `release.yml` run both `unit` and `browser` projects (`npm test` / `npm run test:coverage`). Never bypass them with `--no-verify`.
- Coverage thresholds are 70% combined across `unit` and `browser` for lines, statements, functions, and branches (`vitest.config.ts`). Below that, CI fails.

When CI skips tests (the `test` job of `check.yml`):

- A pull request that changes only the root `*.md` and `docs/` runs `unit` only.
- A push to `main` skips the tests when the merged tree equals the pull request's head.
- Do not filter the workflow with `paths` / `paths-ignore`: `check` and `test` are required checks and would stay pending.

## Tests

- `vitest.config.ts` splits suites into two projects (`unit`: `tests/*.test.ts` without launching a browser; `browser`: `tests/browser/**/*.test.ts` with real Chrome), both inheriting root `setupFiles`, `pool`, `env`, and timeouts via `extends: true`.
- Jev calls are structurally blocked in tests: (1) `vitest.config.ts` clears `TYPESAFE_API_KEY` and `CLOUDFLARE_API_TOKEN` to `""`, (2) `new JevPolicy()` rejects construction under `VITEST` without an explicit `fetch` stub before creating an `Agent` or calling `undiciFetch`, and (3) `tests/setup.ts` replaces `deps.policy` with a throwing stub at module load as well as in `beforeEach` / `afterEach` (and gives every test its own `WEBHAND_HOME` and `WEBHAND_ENGINE=chrome`).
- `tests/jev.ts` provides `ScriptedJev` and `isolate()`. Set `ScriptedJev.moves` to `[operation, element label, value label]` triples to script Jev's choices, then inspect `ScriptedJev.plans` / `states`.
- `tests/helpers.ts` provides `cli(...)`, `cliExit(...)`, `research(...)` / `researchExit(...)`, `readEvents(log)`, `tmpPath()`, and `inDirectory(dir, fn)`.
- Test files run in parallel (`fileParallelism: true`, up to 6 workers locally / 3 on CI in `vitest.config.ts`). Keep each test file focused on one theme and fast so workers stay balanced. Browser tests run real Linux Chrome with a 60 s timeout; always call `cleanup()` from `isolate()` so Chrome processes do not leak.
- Fixtures are local files under `tasks/fixtures/`. Tests do not touch external networks or paid APIs.
- Research task servers and watchers (`research/webhand.ts start --task`, `research/session-reaper.ts`) are described in [Research tools — Serving task pages](docs/research-tools.md#serving-task-pages).

### Golden output

`tests/golden/cases.json` holds the reference output, compared character for character by `tests/golden.test.ts`: `render`, `describePlan`, Jev's state and questions, and list scan output. This is what the agent and Jev read, so it is part of the experiment.

- Use `quote`, `show`, and `toJson` from `src/core/format.ts` for anything printed for the agent or sent to Jev, not template defaults. `toJson` preserves `Map` insertion order.
- If you change golden output on purpose, treat it as an experimental variable: regenerate with `npm run test:golden:update`, review the diff of `cases.json`, and record why in the commit message. `tests/golden/pages.json` is recorded input and stays as is.

### Environment variables for development and tests

For all user-facing environment variables (`TYPESAFE_API_KEY`, `TYPESAFE_MODEL`, `WEBHAND_HOME`, `WEBHAND_ENGINE`, `WEBHAND_MEMORY`, `CLOUDFLARE_*`, etc.), see [Reference — Environment variables](docs/reference.md#environment-variables). Variables used specifically during development and testing:

| Variable | Purpose |
| --- | --- |
| `TYPESAFE_API_KEY`, `CLOUDFLARE_API_TOKEN` | Cleared to `""` by `vitest.config.ts` so tokens in the parent shell never leak into tests (tests checking token handling stub them explicitly) |
| `WEBHAND_LOG` | Log file path override (user-facing; see [Reference — Environment variables](docs/reference.md#environment-variables), also used by tests) |
| `WEBHAND_SCREENSHOTS` | `1` (or `screenshots: true` / `--screenshots`) captures PNGs at start, after each action, and after `replan --restart` into `<log>-screenshots/` (off by default; stdout and Jev input are unchanged). `tests/setup.ts` sets it to `""` for each test, since the person's shell may have it on; a test turns capture on itself |
| `WEBHAND_HAR` | `1` (or `har: true`) records `<log>.har` beside the run log on local Chrome engines. `tests/setup.ts` clears it to `""` for each test |
| `WEBHAND_SETTLE_QUIET_MS` | Per-observation quiet window in ms (`vitest.config.ts` sets `40` so fixture observation waits stay short; product default is `150`). A test that exercises real settling stubs `150` itself |
| `WEBHAND_STARTUP_MS` | Browser startup timeout in ms (`vitest.config.ts` sets `45000`; product default is `15000`) |
| `WEBHAND_ENGINE` | `tests/setup.ts` sets `chrome` for each test, so output does not depend on which browsers the machine has |
| `WEBHAND_RESEARCH_WEB` | `vitest.config.ts` sets `0`, so existing browser suites keep using `file:` fixtures (the research-web suite opts in explicitly) |
| `WEBHAND_RESEARCH_BATCHES` | `tests/setup.ts` points it at a temporary `batches.db` for each test (for the batch queue's database, see [Research tools](docs/research-tools.md#the-queue)) |

For the research-only `WEBHAND_RESEARCH_WEB_IDLE_MS` and `WEBHAND_RESEARCH_SESSION_IDLE_MS`, see [Research tools](docs/research-tools.md#serving-task-pages).

## Commits and pull requests

- Branch from `main`. CI must pass.
- Never commit `.env`, `runs/`, `state/` (holds saved profiles, logins, and batch states), or `.claude/settings.local.json`. These are already in `.gitignore`.
- Keep English and Japanese pairs in sync: `README.md` / `README.ja.md`, `docs/usage.md` / `docs/usage.ja.md`, `docs/reference.md` / `docs/reference.ja.md`, `DEVELOPMENT.md` / `DEVELOPMENT.ja.md`, and `docs/research-tools.md` / `docs/research-tools.ja.md`.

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

`npm version` updates `package.json`, `package-lock.json`, and the version the skills run (`scripts/sync-version.ts`). If you run `npm version` by hand, keep the flag; without it npm commits only `package.json` and the lock file. `node scripts/sync-version.ts --check` lists files that differ, and `tests/version.test.ts` fails on them. Other pages say `webhand@latest`.

`release.yml` verifies that the tag matches `package.json` and is on `main`, runs the checks and tests, and publishes to npm via trusted publishing (provenance attached; never publish locally). `prepublishOnly` runs `npm run check && npm run build && npm run check:package`. The npm tarball ships only `dist/`, `assets/`, the licenses, and the READMEs (`files` in `package.json`).

### If the release stops or fails

It says what is left and what to do next. Run the same command again: it continues from the branch, pull request, merge, or tag that already exists. It never deletes or force-pushes. If the publish itself fails, rerun the failed job; if the code is at fault, fix it and release the next patch version instead of moving the tag.

## Third-party code

`assets/snapshot/`, `src/policies/base.ts`, `src/policies/jev.ts`, and `tasks/fixtures/hotel.html` are adapted from [jev-ultrafast](https://github.com/browser-use/jev-ultrafast) (MIT). Keep the attribution comments and `THIRD_PARTY_LICENSE_jev-ultrafast.txt`.
