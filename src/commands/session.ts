/** `wiz-browser session`: close/list sessions and manage saved profiles and logins (`auth`). */

import { compactJson } from "../mcp/format.ts";
import { executeSession } from "../service/session.ts";
import type { SessionAction } from "../service/types.ts";
import { OK, print } from "./context.ts";
import type { CommandDef } from "./types.ts";

export const sessionCommand: CommandDef = {
  name: "session",
  session: (args) => args.action === "close" || args.action === "auth_save",
  spec: () => ({
    help: "Close/list sessions or manage saved profiles and logins",
    positionals: [
      {
        name: "action",
        choices: [
          "close",
          "list",
          "profile_login",
          "profile_list",
          "profile_delete",
          "auth_save",
          "auth_list",
          "auth_delete",
        ],
      },
      { name: "name", optional: true },
    ],
    options: [
      { name: "id", type: "string", default: "default", help: "Session id" },
      {
        name: "status",
        type: "string",
        choices: ["done", "blocked", "budget", "error", "abandoned"],
        help: "Close status",
      },
      { name: "reason", type: "string", help: "Close reason/evidence" },
      { name: "lesson", type: "string", help: "A short fact for next time, used once the user approves it" },
      { name: "exempt-item", type: "string", help: "Comma-separated checklist item ids excused when closing as done" },
      { name: "url", type: "string", help: "Login URL for profile_login" },
      { name: "chrome", type: "string", choices: ["auto", "linux", "windows"], help: "Chrome host" },
    ],
  }),
  async run(args) {
    const result = await executeSession({
      action: args.action as SessionAction,
      session: args.id,
      status: args.status ?? undefined,
      reason: args.reason ?? undefined,
      lesson: args.lesson ?? undefined,
      exempt_items: args["exempt-item"]
        ? String(args["exempt-item"])
            .split(",")
            .map((entry: string) => entry.trim())
            .filter(Boolean)
        : undefined,
      name: args.name ?? undefined,
      url: args.url ?? undefined,
      chrome: args.chrome ?? undefined,
    });
    print(compactJson(result));
    return OK;
  },
};
