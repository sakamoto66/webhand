/** Every agent --agent can name, one file each. The batch starts them through this table. */

import type { AgentAdapter, AgentName } from "../types.ts";
import { agyAdapter } from "./agy.ts";
import { claudeAdapter } from "./claude.ts";
import { opencodeAdapter } from "./opencode.ts";
import { piAdapter } from "./pi.ts";

const ADAPTERS: Record<AgentName, AgentAdapter> = {
  claude: claudeAdapter,
  agy: agyAdapter,
  opencode: opencodeAdapter,
  pi: piAdapter,
};

/** The agents --agent accepts, in the order the usage line lists them. */
export const AGENT_CHOICES = Object.keys(ADAPTERS) as AgentName[];

/** The adapter named by --agent, or null when the name is not one of AGENT_CHOICES. */
export function agentFor(id: string): AgentAdapter | null {
  return ADAPTERS[id as AgentName] ?? null;
}
