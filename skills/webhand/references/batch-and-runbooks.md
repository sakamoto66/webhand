# webhand Catalog Search, Services, Teach, and Batch Runs

## Large catalogs

For large catalogs, use `webhand catalog --match "REQUEST" [--top 5]` (optionally narrowed with `--service PREFIX`) to rank runbooks with Jev `noul` and read only the top matches (a service with no runbook is ranked by its own information and listed with its facts); to re-read a specific runbook deterministically without calling Jev, use `webhand catalog --runbook SERVICE/NAME` (or `--service PREFIX --runbook NAME`).

## Services and stale facts

- **Service**: when the catalog lists a known service for the site you will work on, pass `--service SERVICE` to `start`. Jev then receives the service's facts at every decision, not only what you copy into the steps. If you started without it, add it with `replan --service SERVICE`.
- **Stale facts**: a fact in the catalog can be out of date. If the page in front of you contradicts a fact (it looks or behaves otherwise), trust the page: plan from what the page shows, not from the fact, and name the fact that was wrong in your final answer.

## Teaching runbooks

The run does not update runbooks by itself. If you replanned, the run ended `blocked`, or it ended `done` without a runbook, add one line: the user can teach webhand from this run with `/webhand-teach <log path>`. Do not write anything yourself.

## Batch runs (repeating a runbook over CSV or JSON)

When the user asks to repeat a saved runbook across rows of a `.csv` or `.json` file:

1. Initialize and validate every row upfront: `webhand batch init --runbook SERVICE/NAME --input PATH` (approved runbooks only; never pass files containing passwords or card numbers).
2. Show the runbook, row count, parameter names, and chosen session posture, and get the user's agreement (using your question tool if available) before starting the first row.
3. For each pending row, run the normal single-row loop: `webhand start --batch ID --session ...` -> `webhand run` -> verify the actual page -> `webhand finish --status ... --reason "..."`.
4. Never retry a row that ended `UNCERTAIN` (`start --batch` refuses it). If a row stops on `blocked`, `error`, or `UNCERTAIN`, tell the user what happened and ask (using your question tool if available) whether to continue with the remaining rows or stop.
5. At the end, run `webhand batch status ID` and report the full per-row result table.
