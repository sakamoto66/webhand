/** `wiz-browser act`: single-shot DOM or Jev Vision (`--visual`) action override. */

import { compactJson } from "../mcp/format.ts";
import { executeAct } from "../service/act.ts";
import type { ActKind } from "../service/types.ts";
import { OK, print } from "./context.ts";
import type { CommandDef } from "./types.ts";

export const actCommand: CommandDef = {
  name: "act",
  session: "required",
  spec: () => ({
    help: "Execute one direct browser action (DOM index or --visual target via Jev Vision)",
    positionals: [
      {
        name: "action",
        choices: ["navigate", "click", "fill", "select", "scroll", "press", "wait", "upload", "tab"],
      },
      { name: "target", optional: true },
    ],
    options: [
      { name: "id", type: "string", default: "default", help: "Session id" },
      { name: "visual", type: "string", help: "Visual target description located via Jev Vision box" },
      { name: "text", type: "string", help: "Text to type for fill (empty string clears)" },
      { name: "url", type: "string", help: "URL for navigate" },
      { name: "direction", type: "string", choices: ["down", "up"], help: "Scroll direction" },
      { name: "key", type: "string", help: "Key name for press" },
      { name: "file", type: "string", help: "Local file path for upload" },
      { name: "tab", type: "int", help: "1-based tab index" },
      { name: "resume", type: "boolean", default: false, help: "Hand back to Jev immediately after acting" },
    ],
  }),
  async run(args) {
    const result = await executeAct({
      session: args.id,
      action: args.action as ActKind,
      target: args.target,
      visual_target: args.visual,
      text: args.text,
      url: args.url ?? (args.action === "navigate" ? args.target : undefined),
      direction: args.direction,
      key: args.key ?? (args.action === "press" ? args.target : undefined),
      file: args.file,
      tab: args.tab,
      resume: Boolean(args.resume),
    });
    print(compactJson(result));
    return result.exit_code ?? OK;
  },
};
