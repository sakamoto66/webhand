import type { Args } from "../args.ts";
import { COMPACT_RENDER_OPTIONS, type RenderBaseline, render } from "../output.ts";
import * as session from "../storage/session.ts";
import { OK, print } from "./context.ts";
import { idOption, readOption } from "./options.ts";
import { openPage, requireSession } from "./shared.ts";
import type { CommandDef } from "./types.ts";

async function commandObserve(args: Args): Promise<number> {
  const state = requireSession();
  const read = (args.read ?? []) as string[];
  await openPage(state, null, false, read, true);
  const onBaseline = (b: RenderBaseline) => {
    state.last_render = b;
  };
  print(args.all ? render(state.page, { onBaseline }) : render(state.page, { ...COMPACT_RENDER_OPTIONS, onBaseline }));
  session.save(state);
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
      readOption(
        "One-shot content to read beyond the viewport for this observation only (does not persist to the session): outline, text, table, list, link, control, media; none suppresses read",
      ),
    ],
  }),
  run: commandObserve,
};
