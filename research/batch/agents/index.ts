/**
 * The hosts a batch can start, registered in one place: one file each in this folder (agents/<tool>/index.ts), which holds
 * everything its host differs in. Nothing outside this folder names a host; it asks the adapter.
 */

import type { AgentAdapter, AgentName } from "../types.ts";
import { agy } from "./agy/index.ts";
import { claude } from "./claude/index.ts";
import { codex } from "./codex/index.ts";
import { opencode } from "./opencode/index.ts";
import { pi } from "./pi/index.ts";

const ADAPTERS: Record<AgentName, AgentAdapter> = { claude, codex, pi, agy, opencode };

/** The agents --agent accepts, in the order the usage line lists them. */
export const AGENT_CHOICES = Object.keys(ADAPTERS) as AgentName[];

/** The agent of a results row that names none (rows from before the batch had a choice), and of an unrecognized caller. */
export const DEFAULT_AGENT: AgentName = "claude";

/** The order in which a caller is looked for: the first whose markers are found is it. */
const DETECT_ORDER: AgentName[] = ["agy", "claude", "opencode", "pi"];

/** The adapter named by --agent, or null when the name is not one of AGENT_CHOICES. */
export function agentFor(id: string): AgentAdapter | null {
  return Object.hasOwn(ADAPTERS, id) ? ADAPTERS[id as AgentName] : null;
}

/** The names of the variables a run's child keeps because a host reads its own folder through them. */
export const hostEnvNames = (): string[] => AGENT_CHOICES.flatMap((name) => ADAPTERS[name].keepEnv ?? []);

/** The adapters that can tell a caller apart, in DETECT_ORDER. */
export const detectable = (): AgentAdapter[] =>
  DETECT_ORDER.map((name) => ADAPTERS[name]).filter((adapter) => adapter.detect);
