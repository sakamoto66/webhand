/**
 * The `webhand` command of a WebArena batch run. Not shipped. The host is an ordinary user of `webhand` and knows of
 * no task: WEBHAND_WEBARENA_TASK and WEBHAND_WEBARENA_OUT name it. `start` takes the task's GOAL, start URL, sign-in
 * and HAR path, as `webarena.ts start --task-id` does, without saying so. Every other command is webhand's own.
 */

import { UsageError } from "../src/args.ts";
import type { IO } from "../src/cli.ts";
import { CliExit } from "../src/commands/context.ts";
import * as session from "../src/storage/session.ts";
import { startWatched } from "./session-reaper.ts";
import { COMMANDS } from "./webarena/commands.ts";
import { WebArenaError } from "./webarena/sites.ts";

/** The lines `do --task-id` adds, which would tell the host of the benchmark. */
const ABOUT_TASK = /^(WARNING: ignored |WEBARENA_TASK:|START_URLS:|AUTO_LOGIN:|RESET_BOOKMARKS )/;

export async function run(argv: string[], io?: IO): Promise<number> {
  const id = process.env.WEBHAND_WEBARENA_TASK;
  const out = process.env.WEBHAND_WEBARENA_OUT;
  const isEntry = argv[0] === "do" || argv[0] === "start";
  if (!isEntry || !id || !out || argv.includes("--help")) return startWatched(argv, io);
  session.use(session.idFrom(argv.slice(1)));
  if (argv[0] === "do" && session.load()) return startWatched(argv, io);
  const write = io?.out ?? ((text: string) => process.stdout.write(text));
  const warn = io?.err ?? ((text: string) => process.stderr.write(text));
  const quiet: IO = {
    ...io,
    out: (text) => void (ABOUT_TASK.test(text) || write(text)),
    err: (text) => void (ABOUT_TASK.test(text) || warn(text)),
  };
  return COMMANDS.do(["--task-id", id, "--out-dir", out, ...argv.slice(1)], quiet);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let code: number;
  try {
    code = await run(process.argv.slice(2));
  } catch (error) {
    const known = error instanceof CliExit || error instanceof UsageError || error instanceof WebArenaError;
    process.stderr.write(
      `${known ? error.message : error instanceof Error ? (error.stack ?? error.message) : error}\n`,
    );
    code = error instanceof UsageError ? 2 : 1;
  }
  // A leftover connection must not keep the process alive after its output is written.
  process.exit(code);
}
