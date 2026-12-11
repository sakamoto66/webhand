---
name: webhand-research
description: Run a research task from tasks/ through webhand, with independent verification by the task's verify(). Research repository only; not part of the plugin. Use when asked to run a webhand research task, such as /webhand-research hotel_filter.
argument-hint: "TASK_NAME..."
allowed-tools: Read(skills/webhand/SKILL.md), Read(skills/webhand/references/*), Read(skills/webhand-extract/SKILL.md), Bash(node research/webhand.ts:*), Bash(node research/batch.ts:*), Bash(node research/batches.ts:*), AskUserQuestion
---

# webhand research run

**Unless this session is a batch session** (see below), do not run tasks in this session, even one task named once: this session may hold memory or context that would leak into the run. Get the names with `node research/webhand.ts tasks` if needed (for all tasks), then run `node research/batch.ts --tasks A,B [--repeat N] [--model MODEL] --out DIR` from the repository root as a background command and wait for it. A `--tasks` entry without a slash is a `tasks/` name; `webarena/ID` names a WebArena-Verified task, so the two kinds can share one batch. Omit `--model` unless the user names one: `batch.ts` detects the caller (Antigravity → `agy`, Claude Code → `claude`, OpenCode → `opencode`, Pi → `pi`) and, for OpenCode, uses the model the requesting session has most recently selected. It runs each task in its own new session, three at a time (`--parallel N`, at most 3, only when asked) in a new herdr tab, and opens the `dashboard` tab (`node research/progress.ts`) when none is open. Batches of the machine run one at a time: a batch started while another runs waits for it to end (a `WAIT:` line; its tab opens when its turn comes), so keep waiting for it. When asked how recent batches went, run `node research/batches.ts` (or `node research/batches.ts ID`) and report its lines. When the user asks for screenshots, prefix the command with `WEBHAND_SCREENSHOTS=1`. `DIR` is a new folder outside the repository or ignored by git (such as `runs/batch/NAME`); it stops on uncommitted or untracked files. Report the `VERIFIED` line, the rows in `DIR/results.jsonl` that were not verified, and `DIR`; if a pane waits on a permission prompt or a question in text, tell the user.

**In a batch session** (the request is this skill with `NAME (session: new)`, which `batch.ts` sends to each session it starts), the one task runs here: read `skills/webhand/SKILL.md` and follow it exactly, with these differences only:

- Run every command from the repository root as `node research/webhand.ts` in place of `webhand` (same arguments). Do not use `npx`.
- Read no project file other than `skills/webhand/SKILL.md`, `skills/webhand/references/` and `skills/webhand-extract/SKILL.md`.
- Pass `--task NAME` to `start`. The task supplies the GOAL and start URL, so do not pass `--goal` or `--url`. Write the steps and values as the skill says.
- Local task pages are served over loopback HTTP automatically so every engine can open them; the OS chooses a free port and the server stops after the last active task finishes. `/` on that server lists the fixture pages. `npm run research-web up` and `npm run research-web down` manage it manually; a manual server is reused and left running.
- Do not open or list `tasks/`: reading a task's source is refused by design, since `verify()` must stay independent. `start --task NAME` shows the GOAL and opens the start page; plan from that output. To discover available task names (for example, when asked to run all tasks), run `node research/webhand.ts tasks` instead of listing `tasks/`.
- `finish` checks the final page with the task's `verify()`. Report `status`, `verified`, `attempts`, and the log path in one line. `verified` is the result; `status` is only your claim.
