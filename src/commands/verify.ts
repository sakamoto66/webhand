/** `wiz-browser verify`: deterministic DOM checks, Jev Vision `visual:` checks, and Playbook regression diffs. */

import { compactJson } from "../mcp/format.ts";
import { executeVerify } from "../service/verify.ts";
import { OK, print } from "./context.ts";
import { parseKv } from "./kv.ts";
import type { CommandDef } from "./types.ts";

export const verifyCommand: CommandDef = {
  name: "verify",
  session: "required",
  spec: () => ({
    help: "Verify DOM and visual: expectations or an approved playbook's checks",
    options: [
      { name: "id", type: "string", default: "default", help: "Session id" },
      {
        name: "check",
        type: "string",
        multiple: true,
        help: "Expectation (text:, no_text:, field:, checked:, count:, url:, title:, visual:)",
      },
      { name: "playbook", type: "string", help: "Approved playbook id whose checks to verify with regression diff" },
      { name: "param", type: "string", multiple: true, metavar: "KEY=VALUE", help: "Playbook parameter" },
      { name: "allow-draft", type: "boolean", default: false, help: "Allow draft playbook checks" },
      { name: "production", type: "boolean", default: false, help: "Refuse non-read_only playbooks" },
      { name: "read-whole", type: "boolean", default: false, help: "Observe full page text before checking" },
    ],
  }),
  async run(args) {
    const result = await executeVerify({
      session: args.id,
      checks: args.check?.length ? args.check : undefined,
      playbook: args.playbook,
      params: parseKv(args.param, "param"),
      allow_draft: Boolean(args.allow_draft),
      production: Boolean(args.production),
      read_whole: Boolean(args.read_whole),
    });
    print(compactJson(result));
    return result.exit_code ?? OK;
  },
};
