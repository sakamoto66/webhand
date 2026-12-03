import type { Args } from "../args.ts";
import { COMPACT_RENDER_OPTIONS } from "../output.ts";
import * as session from "../storage/session.ts";
import { OK, print } from "./context.ts";
import { idOption, readOption } from "./options.ts";
import { hasRegionFilter, openPage, renderForSession, requireSession } from "./shared.ts";
import type { CommandDef } from "./types.ts";

async function commandObserve(args: Args): Promise<number> {
  const state = requireSession();
  const read = (args.read ?? []) as string[];
  await openPage(state, null, false, read, true);
  const showFullRegions = Boolean(args.regions) || hasRegionFilter(state);
  // observe prints the page in full: nothing is left out as unchanged since the last render.
  const options = args.all ? {} : { ...COMPACT_RENDER_OPTIONS, compactRegions: !showFullRegions };
  print(renderForSession(state, options, false));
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
      { name: "regions", type: "boolean", help: "Include the full REGIONS list" },
      readOption(
        "One-shot content to read beyond the viewport for this observation only (does not persist to the session): outline, text, table, list, link, control, media; none suppresses read",
      ),
    ],
  }),
  run: commandObserve,
};
