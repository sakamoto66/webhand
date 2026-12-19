/** Shared command definition contract: each command file declares its own options, help, and handler. */

import type { Args, CommandSpec } from "../args.ts";

export interface CommandDef {
  name: string;
  /** Builds the CommandSpec (options, positionals, help, conflicts) lazily so env defaults are read at parse time. */
  spec: () => Omit<CommandSpec, "run">;
  run: (args: Args) => Promise<number>;
}
