# WebArena-Verified batch, discovery, and reporting

- **Discovering tasks & preflight checks**:
  - When no `TASK_ID` is given (e.g. a site or representative-template batch), list public task metadata with `node research/webarena.ts list [--sites SITE] [--one-per-template] [--pending --out-dir DIR] [--limit N]`. Inspect a single task with `node research/webarena.ts info --task-id ID`.
  - Before a batch run, verify dataset, host memory, site reachability, and auth mode without reading secrets via `node research/webarena.ts doctor [--sites SITE]`.
- **Resource & state discipline**:
  - Keep unused site containers stopped and run heavy sites (especially `gitlab`) sequentially (one session at a time) so headless Chrome starts reliably on memory-constrained hosts.
  - `MUTATE` tasks leave state in the container across runs. When strict isolation or repeatable comparison is needed, have the user recreate the site container (`uvx webarena-verified env stop --site SITE && uvx webarena-verified env start --site SITE`) before/after the round and record whether it was reset.
- After a batch run, aggregate offline with `node research/webarena.ts eval --output-dir DIR [--sites SITE]` and generate the complete summary table (including all failed/blocked/incomplete runs) with `node research/webarena.ts report --output-dir DIR`.
- **HTML report** (runs with screenshots: the command ran with `WEBHAND_SCREENSHOTS=1`): after `eval`, run `node research/webarena.ts html --output-dir DIR` and report the `HTML_REPORT:` path. A batch does this itself. It writes `DIR/index.html` and a page per task (`DIR/ID/ID.html`) (task text, score, plan, every step with its screenshot, links to the files, including `eval_result.json` for the user to open). Then, for each task that did not succeed, find from `webhand.jsonl`, `network.har`, and the screenshots the last step that went as planned, write `DIR/notes.json` as `{"ID": {"ok_until": STEP, "summary": "where and how it went wrong", "detail": "evidence"}}` (leave `ok_until` out when no step went wrong, and say so). In the same entry add `"plan"`, one object per item of each attempt's plan: `{"attempt": 1, "item": 4, "state": "met", "step": 20, "evidence": "..."}`, where `state` is `met`, `unmet`, or `unknown` against the item's "done when", `step` is the step that met it (or was meant to; `"再"` for that attempt's restart screen, left out when there is none), and anything the screenshots or `network.har` do not show is `unknown`. Then run `html` again. Write only what the records show, mark guesses as guesses, and never open `eval_result.json` or the dataset for it. Tell the user the screenshots show typed values and the HAR holds cookies.

## More than one task

`research/batch.ts` runs each task in its own new Claude Code session, three at a time in a new herdr tab with a `research/progress.ts` pane, then runs `eval` and `report`. All batches of the machine share those three slots: a batch started while another runs waits its turn (a `WAIT:` line; its tab opens when its first run starts), so keep waiting for it. Report any `WARNING: bookmarks not reset` line. Do not start webhand sessions yourself. Name a WebArena task `webarena/ID` in the same `--tasks` list as any `tasks/` names; `--webarena ID` still means the same thing, so both kinds can run in one batch.

1. Run `doctor` and `list` (above) to check the environment and get the IDs and intents.
2. Choose `--serial`: every task whose intent could change data on a site (create, update, delete, cancel, approve, set, send, and the like), and every one you are unsure about. Judge from the public intent only. These run one at a time after all the others, with no run of any batch beside them, because tasks on a site share its container.
3. When strict isolation is needed, have the user recreate the site container first (above) and record whether it was reset.
4. Run from the repository root, as a background command, and wait for it to end:

   ```bash
   node research/batch.ts --tasks webarena/ID,webarena/ID,... --serial webarena/ID,webarena/ID --model claude-sonnet-5-5 --out DIR
   ```

   Use another `--model` or `--parallel N` only when the user asks. `DIR` is a new folder outside the repository or ignored by git (such as `runs/webarena/NAME`); the same `DIR` again runs only the tasks without a line in `DIR/results.jsonl`. It stops on uncommitted or untracked files. Dataset and config paths come from the environment (`WEBARENA_DATASET`, `WEBARENA_CONFIG`), which it passes to every session. When the user asks for screenshots, prefix the command with `WEBHAND_SCREENSHOTS=1`; the batch then writes the HTML report (above: add the notes after it).
5. Report the output's summary table, the runs that did not reach `run_end` or that blocked (`DIR/results.jsonl`), and `DIR`. A permission prompt or a question in text gets no answer: tell the user which pane waits.
