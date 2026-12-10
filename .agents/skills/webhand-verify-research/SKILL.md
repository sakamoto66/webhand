---
name: webhand-verify-research
description: Run the webhand-verify skill from the research repository, with the repository's own CLI. Research repository only; not part of the plugin. Use when asked to run a verify experiment round.
argument-hint: "the acceptance criteria and the URL to check"
allowed-tools: Read(skills/webhand-verify/SKILL.md), Read(skills/webhand/SKILL.md), Read(skills/webhand/references/*), Bash(node research/webhand.ts:*), AskUserQuestion
---

# webhand-verify research run

Read `skills/webhand-verify/SKILL.md` and follow it exactly, with this difference only: run every command from the repository root as `node research/webhand.ts` in place of `webhand` (same arguments). Do not use `npx`. It reuses the rules of `skills/webhand/SKILL.md` and its `references/`; read them too. Read no other project file.

Do not open or list `tasks/` or any fixture folder: the pages under test are reached only through the browser.
