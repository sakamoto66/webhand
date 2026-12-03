/** What some commands need of the chooser beyond Policy: the scans' own interfaces. */

import type { Policy } from "../core/types.ts";
import { CliExit } from "./context.ts";

/** The policy as T, or the command stops with refusal when there is none or it lacks one of the methods. */
export function capability<T>(policy: Policy | null, methods: (keyof T & string)[], refusal: string): T {
  if (!policy || !methods.every((method) => method in policy)) throw new CliExit(refusal);
  return policy as unknown as T;
}
