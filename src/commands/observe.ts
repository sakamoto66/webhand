import type { Args } from "../args.ts";
import { COMPACT_RENDER_OPTIONS, render } from "../output.ts";
import { OK, print } from "./context.ts";
import { idOption, readOption } from "./options.ts";
import { hasRegionFilter, openPage, requireSession } from "./shared.ts";
import type { CommandDef } from "./types.ts";

async function commandObserve(args: Args): Promise<number> {
  const state = requireSession();
  const read = (args.read ?? []) as string[];
  await openPage(state, null, false, read, true);
  const showFullRegions = Boolean(args.regions) || hasRegionFilter(state);
  print(
    args.all ? render(state.page) : render(state.page, { ...COMPACT_RENDER_OPTIONS, compactRegions: !showFullRegions }),
  );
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
      { name: "regions", type: "boolean", help: "Include the full REGIONS list" },
      readOption(
        "One-shot content to read beyond the viewport for this observation only (does not persist to the session): outline, text, table, list, link, control, media; none suppresses read",
      ),
    ],
  }),
  run: commandObserve,
};
