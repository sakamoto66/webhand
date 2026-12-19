/**
 * The argv form of `do` and `session` for the research runners (not shipped). The shipped CLI has no browser
 * commands: these parse the options and call executeDo / executeSession with the runner's hooks.
 */

import { type Args, type CommandSpec, parse } from "../../src/args.ts";
import type { IO } from "../../src/cli.ts";
import { CliExit, getContext, type Hooks, OK, setContext } from "../../src/commands/context.ts";
import type { CommandDef } from "../../src/commands/types.ts";
import { WizBrowserError } from "../../src/core/errors.ts";
import * as session from "../../src/storage/session.ts";
import { doCommand } from "./do.ts";
import { sessionCommand } from "./session.ts";

const COMMANDS: CommandDef[] = [doCommand, sessionCommand];

const processIO: IO = {
  out: (text) => {
    process.stdout.write(text);
  },
  err: (text) => {
    process.stderr.write(text);
  },
};

/** `do` always writes to its session; `session` only when it closes it or saves its login. */
function writesSession(command: string, args: Args): boolean {
  return command === "do" || args.action === "close" || args.action === "auth_save";
}

/** Picks the session a command works on and holds its lock until the command ends. Returns the release function. */
function takeSession(command: string, args: Args): () => void {
  if (!writesSession(command, args)) {
    session.use();
    return () => {};
  }
  try {
    session.use(args.id);
    return session.lock();
  } catch (error) {
    if (error instanceof WizBrowserError) throw new CliExit(error.message);
    throw error;
  }
}

/** Runs one command and returns its exit code, as main() does. */
export async function runCommand(argv: string[], io: IO = processIO, hooks: Hooks = {}): Promise<number> {
  const specs: Record<string, CommandSpec> = {};
  for (const def of COMMANDS) specs[def.name] = { ...def.spec(), run: def.run };
  const parsed = parse(argv, specs);
  if ("help" in parsed) {
    io.out(parsed.help);
    return OK;
  }
  setContext({ out: [], err: io.err, log: null, hooks });
  const current = getContext();
  const release = takeSession(parsed.command, parsed.args);
  try {
    return await parsed.run(parsed.args);
  } catch (error) {
    if (error instanceof WizBrowserError) throw new CliExit(error.message);
    throw error;
  } finally {
    release();
    io.out(current.out.join(""));
  }
}
