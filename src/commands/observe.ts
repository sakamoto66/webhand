import type { Args } from "../args.ts";
import { COMPACT_RENDER_OPTIONS, render } from "../output.ts";
import { OK, print } from "./context.ts";
import { idOption } from "./options.ts";
import { openPage, requireSession } from "./shared.ts";
import type { CommandDef } from "./types.ts";

async function commandObserve(args: Args): Promise<number> {
  const state = requireSession();
  await openPage(state);
  print(args.all ? render(state.page) : render(state.page, COMPACT_RENDER_OPTIONS));
  return OK;
}

export const observeCommand: CommandDef = {
  name: "observe",
  session: "required",
  spec: () => ({
    help: "Print the current page",
    options: [
      idOption(),
      { name: "all", type: "boolean", help: "Include offscreen elements and all dropdown options" },
    ],
  }),
  run: commandObserve,
};
