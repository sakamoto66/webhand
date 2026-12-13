# Tasks whose expected answer was read

One line per task, with the change designed from its answer. No answers and no task wording here.

| Date | Task | Intent template | Change designed from the answer |
|---|---|---|---|
| 2026-12-13 | 2 | 279 | rank kinds by their totals |
| 2026-12-13 | 5 | 279 | rank kinds by their totals |
| 2026-12-13 | 6 | 279 | none yet |
| 2026-12-13 | 65 | 276 | a named status alone; "Nth most" counts distinct values |
| 2026-12-13 | 115 | 245 | none yet |
| 2026-12-13 | 130 | 1002 | `extract text --scroll` returns each line once |
| 2026-12-13 | 131 | 1002 | `extract text --scroll` returns each line once |
| 2026-12-13 | 185 | 368 | none yet |
| 2026-12-13 | 203 | 366 | none yet |
| 2026-12-13 | 204 | 366 | none yet |
| 2026-12-13 | 375 | 266 | none yet |
| 2026-12-13 | 423 | 237 | none yet |

## Left out of improvement targets

A task whose grader looks impossible to satisfy through the browser. Do not pick it for runs that look for changes to make, and count it apart when reporting a score.

| Date | Task | Reason |
|---|---|---|
| 2026-12-13 | 423 | the network check asks for a GET with a request body on the save URL, which a normal page action does not send (read from `eval_result.json` and the evaluator code; not tried by saving) |
