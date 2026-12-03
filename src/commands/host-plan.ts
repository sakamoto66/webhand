/**
 * The host's whole plan (`--stage`, `--requirement`): who does each stage, including the ones Jev does not do. It is
 * only written to the run log as `host_plan`; it is not saved in the session and never reaches Jev.
 */

import type { OptionSpec } from "../args.ts";
import { quote } from "../core/format.ts";

const OWNERS = ["agent", "jev", "extract", "person"] as const;

type Stage = { owner: (typeof OWNERS)[number]; what: string } & ({ done_when: string } | { output: string });

export interface HostPlan {
  stages: Stage[];
  requirements: string[];
}

export function hostPlanOptions(): OptionSpec[] {
  return [
    {
      name: "stage",
      type: "string",
      multiple: true,
      metavar: "STAGE",
      help: 'A stage of the whole plan, only logged: "OWNER: WHAT; done when CONDITION" or "OWNER: WHAT; output: OUTPUT" (OWNER: agent, jev, extract, person)',
    },
    {
      name: "requirement",
      type: "string",
      multiple: true,
      metavar: "TEXT",
      help: "One requirement of the request, only logged",
    },
  ];
}

/** One --stage. Throws with the message that follows "REJECTED: ". */
function parseStage(text: string): Stage {
  const reject = (why: string) => new Error(`--stage ${quote(text)}: ${why}`);
  const colon = text.indexOf(":");
  const owner = OWNERS.find((name) => name === text.slice(0, Math.max(colon, 0)).trim());
  if (!owner) throw reject(`start with the owner, one of ${OWNERS.join(", ")}, then ":"`);
  const rest = text.slice(colon + 1);
  const marker = /;\s*(done when(?=\s|$)|output:)/i.exec(rest);
  if (!marker) throw reject('end with "; done when CONDITION" or "; output: OUTPUT"');
  const what = rest.slice(0, marker.index).trim();
  const end = rest.slice(marker.index + marker[0].length).trim();
  if (!what) throw reject("say what the stage does");
  if (!end) throw reject(`nothing follows "${marker[1]}"`);
  return marker[1].toLowerCase() === "output:" ? { owner, what, output: end } : { owner, what, done_when: end };
}

/** The whole plan the options give, or null when neither was given. Throws on a stage that does not parse. */
export function parseHostPlan(stages: string[], requirements: string[]): HostPlan | null {
  if (!(stages.length || requirements.length)) return null;
  return { stages: stages.map(parseStage), requirements };
}
