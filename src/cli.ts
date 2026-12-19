/**
 * The shipped CLI: `mcp` (the server the coding agent uses) and `doctor`. Each command declares its own spec and
 * handler under commands/; this file parses argv and maps domain errors to CliExit.
 */

import { parse as parseArgs } from "./args.ts";
import { CliExit, getContext, OK, setContext } from "./commands/context.ts";
import { commandSpecs } from "./commands/index.ts";
import { WizBrowserError } from "./core/errors.ts";

export interface IO {
  out: (text: string) => void;
  err: (text: string) => void;
}

const processIO: IO = {
  out: (text) => {
    process.stdout.write(text);
  },
  err: (text) => {
    process.stderr.write(text);
  },
};

/**
 * Runs one command and returns its exit code. A CliExit or UsageError is thrown after the output is written,
 * so the caller prints its message and exits with 1 or 2.
 */
export async function main(argv: string[], io: IO = processIO): Promise<number> {
  const parsed = parseArgs(argv, commandSpecs());
  if ("help" in parsed) {
    io.out(parsed.help);
    return OK;
  }
  setContext({ out: [], err: io.err, log: null, hooks: {} });
  const current = getContext();
  try {
    return await parsed.run(parsed.args);
  } catch (error) {
    if (error instanceof WizBrowserError) throw new CliExit(error.message);
    throw error;
  } finally {
    io.out(current.out.join(""));
  }
}
