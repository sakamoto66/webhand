---
name: webhand-webarena-research
description: Run a ServiceNow/webarena-verified benchmark task through webhand, recording network.har and agent_response.json for deterministic offline evaluation. Research repository only; not part of the plugin. Use when asked to run a WebArena-Verified benchmark task, such as /webhand-webarena-research 108.
argument-hint: "[TASK_ID... | --sites SITE] [--out-dir DIR]"
allowed-tools: Read(.agents/skills/webhand-webarena-research/references/*), Bash(node research/webarena.ts:*), Bash(node research/batch.ts:*), AskUserQuestion
---

# webhand WebArena-Verified research run

Do not run tasks in this session, even one task named once: this session may hold memory or context that would leak into the run. For any task run (one task runs as a batch of one, `--tasks webarena/ID`), task discovery (`list`/`doctor`), batch `eval`/`report`, or an HTML report / `notes.json`, read `.agents/skills/webhand-webarena-research/references/batch-ops.md` and follow it.

`research/batch.ts` starts each task's host with a plain `/webhand` request (the task's intent, its start URL, and the shape of the answer), so what is measured is the `webhand` skill as a user runs it. **Never open or read** the WebArena dataset JSON (`state/webarena/*.json`), `eval_result.json`, or `state/webarena/config.json`: reading expected answers invalidates the benchmark, and the config file may hold test-environment auto-login credentials.

Keep `webarena_verified_score` distinct from `tasks/`'s `verify()` — never call it `verify()`.
