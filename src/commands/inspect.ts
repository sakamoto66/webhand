/** `wiz-browser inspect`: inspect/manage tabs, console logs, network requests, explore findings, and downloads. */

import { compactJson } from "../mcp/format.ts";
import { executeInspect } from "../service/inspect.ts";
import type { InspectWhat } from "../service/types.ts";
import { OK, print } from "./context.ts";
import type { CommandDef } from "./types.ts";

export const inspectCommand: CommandDef = {
  name: "inspect",
  session: "required",
  spec: () => ({
    help: "Inspect or manage browser tabs, console, network, findings, or downloads",
    positionals: [{ name: "what", choices: ["tabs", "console", "network", "findings", "downloads"] }],
    options: [
      { name: "id", type: "string", default: "default", help: "Session id" },
      {
        name: "tab-action",
        type: "string",
        choices: ["list", "switch", "new", "close"],
        help: "Tab action (what=tabs)",
      },
      { name: "tab", type: "int", help: "1-based tab index" },
      { name: "url", type: "string", help: "URL for tab-action=new" },
      { name: "filter", type: "string", help: "Filter console or network entries" },
    ],
  }),
  async run(args) {
    const result = await executeInspect({
      session: args.id,
      what: args.what as InspectWhat,
      tab_action: args.tab_action,
      tab_index: args.tab,
      url: args.url,
      filter: args.filter,
    });
    print(compactJson(result));
    return result.exit_code ?? OK;
  },
};
