/** Registry of wiz-browser's 9 CLI commands. */

import type { Args, CommandSpec } from "../args.ts";
import { actCommand } from "./act.ts";
import { doCommand } from "./do.ts";
import { doctorCommand } from "./doctor.ts";
import { inspectCommand } from "./inspect.ts";
import { mcpCommand } from "./mcp.ts";
import { playbookCommand } from "./playbook.ts";
import { readCommand } from "./read.ts";
import { sessionCommand } from "./session.ts";
import type { CommandDef } from "./types.ts";
import { verifyCommand } from "./verify.ts";

const DEFINITIONS: CommandDef[] = [
  mcpCommand,
  doCommand,
  readCommand,
  actCommand,
  verifyCommand,
  inspectCommand,
  playbookCommand,
  sessionCommand,
  doctorCommand,
];

const BY_NAME = new Map<string, CommandDef>();
for (const def of DEFINITIONS) {
  BY_NAME.set(def.name, def);
}

/** Builds the CommandSpec table passed to args.parse(). */
export function commandSpecs(): Record<string, CommandSpec> {
  const specs: Record<string, CommandSpec> = {};
  for (const def of DEFINITIONS) {
    specs[def.name] = { ...def.spec(), run: def.run };
  }
  return specs;
}

/** Whether running `command` with `args` requires acquiring the session lock. */
export function needsSession(command: string, args: Args): boolean {
  const mode = BY_NAME.get(command)?.session ?? "none";
  if (mode === "required") return true;
  if (typeof mode === "function") return mode(args);
  return false;
}
