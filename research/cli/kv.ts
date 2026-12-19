/** Tiny helper to parse repeatable `KEY=VALUE` CLI flags into a plain object. */

import { CliExit } from "../../src/commands/context.ts";

export function parseKv(items: string[] | undefined, flagName: string): Record<string, string> | undefined {
  if (!items?.length) return undefined;
  const out: Record<string, string> = {};
  for (const raw of items) {
    const eq = raw.indexOf("=");
    if (eq <= 0) throw new CliExit(`Expected --${flagName} KEY=VALUE, got ${JSON.stringify(raw)}`);
    const key = raw.slice(0, eq).trim();
    const val = raw.slice(eq + 1);
    if (!key) throw new CliExit(`Empty key in --${flagName} ${JSON.stringify(raw)}`);
    out[key] = val;
  }
  return out;
}
