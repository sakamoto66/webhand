/** Does what the step decided about its item: hand it over, stop, scan the list, or ask Jev for the operation. */

import type { AgentResult } from "../outcomes.ts";
import { askJev, handReadItem, runScan } from "./ask.ts";
import type { Loop } from "./context.ts";
import { followDecision } from "./decide.ts";
import { type FocusAction, handOver } from "./focus.ts";
import { stopWithExemptions } from "./stops.ts";

export async function followFocus(loop: Loop, action: FocusAction): Promise<AgentResult | null> {
  switch (action.next) {
    case "hand_to_host":
    case "hand_to_human":
    case "read_ready":
      return handOver(loop, action);
    case "read_focus":
      return handReadItem(loop, action.item);
    case "stop":
      return stopWithExemptions(loop, action.reason);
    case "scan":
      return runScan(loop, action.item);
    case "ask_jev":
      return followDecision(loop, await askJev(loop, action.focus));
    case "pick_item":
    case "restart":
      return null;
  }
}
