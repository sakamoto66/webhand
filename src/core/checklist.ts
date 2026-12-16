/** Wording shared by the checklist loop and the state Jev reads. No model and no page here. */

import type { Item } from "./types.ts";

/** The ids that must hold before the item can be advanced, after the OR groups are read. */
export function unmetRequires(item: Item, done: ReadonlySet<string>): string[] {
  const unmet: string[] = [];
  for (const entry of item.requires ?? []) {
    if (Array.isArray(entry)) {
      if (!entry.some((id) => done.has(id))) unmet.push(entry.join(" or "));
    } else if (!done.has(entry)) {
      unmet.push(entry);
    }
  }
  return unmet;
}

/** One line naming an item and the kind of item it is. */
export function describeItem(item: Item): string {
  const marks: string[] = [];
  if (item.kind === "condition") marks.push("condition");
  if (item.actor && item.actor !== "agent") marks.push(item.actor);
  if (item.type === "event") marks.push("event");
  return marks.length ? `${item.id} (${marks.join(", ")}) ${item.what}` : `${item.id} ${item.what}`;
}
