---
name: webhand-webarena-research
description: Run a ServiceNow/webarena-verified benchmark task through webhand, recording network.har and agent_response.json for deterministic offline evaluation. Research repository only; not part of the plugin. Use when asked to run a WebArena-Verified benchmark task, such as /webhand-webarena-research 108.
argument-hint: "[TASK_ID... | --sites SITE] [--out-dir DIR]"
allowed-tools: Read(skills/webhand/SKILL.md), Read(skills/webhand/references/*), Read(.agents/skills/webhand-webarena-research/references/*), Bash(node research/webarena.ts:*), Bash(node research/batch.ts:*), AskUserQuestion
---

# webhand WebArena-Verified research run

**When the request names more than one task, asks for task discovery (`list`/`doctor`), batch `eval`/`report`, or an HTML report / `notes.json`**, read `.agents/skills/webhand-webarena-research/references/batch-ops.md` and follow it instead of running multiple tasks in this session. **One task** runs here: read `skills/webhand/SKILL.md` and follow it exactly, with these differences only:

- Run every command from the repository root as `node research/webarena.ts` in place of `webhand` (same arguments). Do not use `npx`.
- **Never open or read** the WebArena dataset JSON (`state/webarena/*.json`), `eval_result.json`, or `state/webarena/config.json`: reading expected answers invalidates the benchmark, and the config file may hold test-environment auto-login credentials.
- **Fast startup (single task)**: skip `catalog` and `doctor`. In Turn 1, read `skills/webhand/SKILL.md` and run `node research/webarena.ts info --task-id ID` in parallel, then start and run in one command: `node research/webarena.ts start --task-id ID [--out-dir DIR] --step "..." [--value "..."] --run`. Always pass `--run` on `start` so the first attempt runs immediately. Include every search term, filter value, name, ID, or date from the intent as `--value "LABEL=VALUE"` on `start` (Jev cannot type values mentioned only in `--step`, and omitting them causes an extra `NEEDS_VALUE` round trip). The task supplies the GOAL, start URL, and HAR output path (`network.har`), so never pass `--goal`, `--url`, or `--har`.
- When `START_URLS:` lists more than one URL (a multi-site task), the first URL is already open; visit the others during the run when needed (`answer --url` or `replan --url`).
- Always end with `node research/webarena.ts finish`, supplying both webhand's `--status` and WebArena-Verified's structured `FinalAgentResponse` fields:
  - `--task-type RETRIEVE|MUTATE|NAVIGATE`: `NAVIGATE` when reaching/displaying the target page is the goal; `RETRIEVE` when returning answer value(s); `MUTATE` when creating, updating, or deleting state.
  - `--wa-status SUCCESS|ACTION_NOT_ALLOWED_ERROR|PERMISSION_DENIED_ERROR|NOT_FOUND_ERROR|DATA_VALIDATION_ERROR|UNKNOWN_ERROR`: use `SUCCESS` when fulfilled; when a `RETRIEVE` query asks for matching items, records, or attributes and 0 matching items exist, use `NOT_FOUND_ERROR` (omit `--retrieved-data`), whereas a count/aggregate query whose answer is `0` uses `SUCCESS` with `'[0]'`. For other unfulfilled/`blocked` outcomes, pick the matching error code (`NOT_FOUND_ERROR` for missing target, `PERMISSION_DENIED_ERROR` / `ACTION_NOT_ALLOWED_ERROR` for forbidden actions, `DATA_VALIDATION_ERROR` for invalid input/constraints, `UNKNOWN_ERROR` for UI/environment blockers).
  - `--retrieved-data '<JSON array>'`: required for `RETRIEVE` + `SUCCESS` (always a JSON array even for one value, e.g. `'["Item A"]'` or `'[0]'`, containing concise extracted values without prose wrappers); omit when `--wa-status` is not `SUCCESS` and for `MUTATE` / `NAVIGATE`.
  - `--error-details '<concise reason>'`: omit when `--wa-status SUCCESS`; explain why when an error status is reported. It is written to the run log, not to `agent_response.json`.
  - Add `--eval` when asked to score immediately with `uvx webarena-verified eval-tasks` (prints a compact single-line `WEBARENA_VERIFIED_SCORE` by default; add `--verbose` for full evaluator logs).
- Report `status`, `task_type`, `wa_status`, `attempts`, `log`, `har`, `agent_response`, and (if evaluated) `webarena_verified_score`. Keep `webarena_verified_score` distinct from `tasks/`'s `verify()` — never call it `verify()`.
