/** Chooses which of a row's links opens its item, asking Jev once per row shape. */

import type { Recorder } from "../../core/metrics.ts";
import { type LinkChooser, type ListRow, NOUL_NO, NOUL_YES, type RowLink } from "./types.ts";

const LINK_NAME_CHARS = 80;
/** In a list of this many rows or fewer, links share an answer only when their names and path endings are equal. */
const SMALL_LIST = 3;
/** Link questions asked in one drilldown, the pages loaded by --more included. */
const MAX_LINK_QUESTIONS = 10;

/** The address of a link without its query or fragment. A local file's folders are left out. */
function shownPath(href: string, listUrl: string): string {
  const url = new URL(href, listUrl);
  if (url.protocol === "file:") return url.pathname.split("/").at(-1) ?? "";
  return url.host === new URL(listUrl).host ? url.pathname : `//${url.host}${url.pathname}`;
}

/** Rows of one shape have links at the same places that lead to the same folders. */
function rowShape(row: ListRow): string {
  const folder = (href: string) => {
    const url = new URL(href);
    const folders = url.pathname.split("/").slice(0, -1);
    return `${url.protocol}//${url.host}${folders.map((part) => (/\d/.test(part) ? "#" : part)).join("/")}`;
  };
  return JSON.stringify([row.list, row.links.map((link) => [link.at, folder(link.href)])]);
}

/**
 * What a link says it does: its name, and the end of its path with the query. Numbers are masked. The query is only
 * compared here and never sent.
 */
function linkTerms(link: RowLink): [string, string] {
  const mask = (text: string) => text.replace(/\d+/g, "#");
  const url = new URL(link.href);
  const query = [...url.searchParams].map(([key, value]) => `${key}=${value}`).sort();
  return [mask(link.name.toLowerCase()), mask(`${url.pathname.split("/").at(-1)}?${query.join("&")}`)];
}

/** For each link place of a shape, how often each name and each path ending occurs in the rows seen. */
interface ShapeRows {
  rows: number;
  places: [Map<string, number>, Map<string, number>][];
}

/**
 * The term as rows are compared by it, or null for one that names this row alone, such as a title. A term counts when
 * rows repeat it, when most terms at that place repeat (a column of actions, even one used once), or when the rows are
 * too few to tell.
 */
function shared(term: string, counts: Map<string, number>, rows: number): string | null {
  const tells = rows <= SMALL_LIST || counts.size * 2 <= rows || (counts.get(term) ?? 0) > 1;
  return tells ? term : null;
}

type LinkVerdict = { sure: "yes" | "no" | "unsure"; index: number; terms: [string, string][] };

/**
 * Picks the link to visit for each row, or null for a row without a detail link. --link-text is the user's own choice;
 * otherwise Jev is asked, and another row of the same shape takes the answer only when the link it would visit has the
 * same shared name and path ending (every link, for a row without a detail link). After MAX_LINK_QUESTIONS, a row that
 * no answer serves takes its first link as unsure. All rows must be passed to `see` before they are picked from.
 */
export function linkPicker(
  chooser: LinkChooser | null,
  linkText: string | null,
  listUrl: string,
  recorder: Recorder,
  attempt: number,
) {
  const shapes = new Map<string, ShapeRows>();
  const verdicts = new Map<string, LinkVerdict[]>();
  let questions = 0;
  let overLimit = 0;
  const see = (row: ListRow) => {
    if (row.bare || linkText) return;
    const shape = rowShape(row);
    const seen = shapes.get(shape) ?? { rows: 0, places: row.links.map(() => [new Map(), new Map()]) };
    shapes.set(shape, seen as ShapeRows);
    seen.rows += 1;
    row.links.forEach((link, i) => {
      linkTerms(link).forEach((term, part) => {
        const counts = seen.places[i][part] as Map<string, number>;
        counts.set(term, (counts.get(term) ?? 0) + 1);
      });
    });
  };
  const pick = async (row: ListRow): Promise<{ href: string; uncertain: boolean } | null> => {
    if (row.bare || linkText) return { href: row.links[0].href, uncertain: false };
    const shape = rowShape(row);
    const { rows, places } = shapes.get(shape) as ShapeRows;
    const terms = row.links.map(linkTerms);
    const alike = (other: [string, string][], i: number) =>
      places[i].every((counts, part) => shared(terms[i][part], counts, rows) === shared(other[i][part], counts, rows));
    const known = verdicts.get(shape) ?? [];
    let verdict = known.find((v) =>
      v.sure === "no" ? row.links.every((_, i) => alike(v.terms, i)) : alike(v.terms, v.index),
    );
    if (!verdict) {
      if (!chooser) throw new Error("A Jev chooser is required to pick drilldown links without --link-text");
      if (questions >= MAX_LINK_QUESTIONS) {
        if (!overLimit) recorder.event("drilldown_link_limit", { attempt, limit: MAX_LINK_QUESTIONS });
        overLimit += 1;
        return { href: row.links[0].href, uncertain: true };
      }
      questions += 1;
      const views = row.links.map((link, i) => ({
        key: String(i + 1),
        name: link.name.slice(0, LINK_NAME_CHARS),
        path: shownPath(link.href, listUrl),
      }));
      const answer = await chooser.detailLink(row.row, views);
      recorder.flushCalls(chooser);
      const sure = answer.noul >= NOUL_YES ? "yes" : answer.noul <= NOUL_NO ? "no" : "unsure";
      // An unsure row's first link is visited, so that is the link another row must share.
      const index = sure === "yes" ? views.findIndex((view) => view.key === answer.key) : 0;
      verdict = { sure, index, terms };
      verdicts.set(shape, [...known, verdict]);
      recorder.event("drilldown_link", { attempt, links: views.length, choice: answer.key, noul: answer.noul, sure });
    }
    if (verdict.sure === "no") return null;
    return { href: row.links[verdict.index].href, uncertain: verdict.sure === "unsure" };
  };
  return {
    see,
    pick,
    /** Rows that took their first link because no more questions could be asked. */
    overLimit: () => overLimit,
  };
}
