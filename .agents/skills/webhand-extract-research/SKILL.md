---
name: webhand-extract-research
description: Run the webhand-extract skill from the research repository, with the repository's own CLI. Research repository only; not part of the plugin. Use when asked to run an extract experiment round.
argument-hint: "what to read, and the URL"
allowed-tools: Read(skills/webhand-extract/SKILL.md), Read(skills/webhand/SKILL.md), Read(skills/webhand/references/*), Bash(node research/webhand.ts:*), AskUserQuestion
---

# webhand-extract research run

Read `skills/webhand-extract/SKILL.md` and follow it exactly, with this difference only: run every command from the repository root as `node research/webhand.ts` in place of `webhand` (same arguments). Do not use `npx`. It reuses the rules of `skills/webhand/SKILL.md` and its `references/`; read them too. Read no other project file.

Do not open or list `tasks/` or any fixture folder: the pages under test are reached only through the browser.
