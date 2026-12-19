/** Registry of wiz-browser's CLI commands. Browser operations are MCP tools only (see mcp/). */

import type { CommandSpec } from "../args.ts";
import { doctorCommand } from "./doctor.ts";
import { mcpCommand } from "./mcp.ts";
import type { CommandDef } from "./types.ts";

const DEFINITIONS: CommandDef[] = [mcpCommand, doctorCommand];

/** Builds the CommandSpec table passed to args.parse(). */
export function commandSpecs(): Record<string, CommandSpec> {
  const specs: Record<string, CommandSpec> = {};
  for (const def of DEFINITIONS) {
    specs[def.name] = { ...def.spec(), run: def.run };
  }
  return specs;
}
