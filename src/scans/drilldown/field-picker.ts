/** Takes the values of --fields from a detail page's observed fields. */

import type { Recorder } from "../../core/metrics.ts";
import type { Page, Plan } from "../../core/types.ts";
import { textBlocks } from "../text-blocks.ts";
import { type Detail, type FieldJudge, type FieldMatch, type FieldResult, NOUL_NO, NOUL_YES } from "./types.ts";

const MAX_LABELS = 60;
const LABEL_CHARS = 80;
const SNIPPET_CHARS = 1500;

/**
 * Takes the page's fields that fit the words of --fields. A word that exactly one field name equals, ignoring case, is
 * that field. Jev is asked about the other words, once per set of field names, with the names only; code copies the
 * values. For a word without a sure field it also picks the blocks of the page about it.
 */
export function fieldPicker(judge: FieldJudge, wanted: string[], plan: Plan, recorder: Recorder, attempt: number) {
  const answers = new Map<string, Map<string, FieldMatch>>();
  return async (detail: Detail, listPage: Page): Promise<FieldResult> => {
    const all = Object.entries(detail.fields);
    const exact = new Map<string, [string, string]>();
    for (const word of wanted) {
      const equal = all.filter(([label]) => label.toLowerCase() === word.toLowerCase());
      if (equal.length === 1) exact.set(word, equal[0]);
    }
    const asked = wanted.filter((word) => !exact.has(word));
    const observed = all.slice(0, MAX_LABELS);
    const labels = observed.map(([label], i) => ({ key: String(i + 1), label: label.slice(0, LABEL_CHARS) }));
    const signature = JSON.stringify([asked, labels]);
    let matches = answers.get(signature);
    if (!matches && asked.length && labels.length) {
      matches = await judge.matchFields(asked, labels);
      recorder.flushCalls(judge);
      answers.set(signature, matches);
      recorder.event("drilldown_fields", {
        attempt,
        labels: labels.length,
        matches: asked.map((word) => ({ ...matches?.get(word) })),
      });
    }
    const fields: Record<string, string> = {};
    const found: Record<string, string> = {};
    const missing: string[] = [];
    const uncertain: NonNullable<FieldResult["uncertain_fields"]> = [];
    for (const word of wanted) {
      const equal = exact.get(word);
      if (equal) {
        fields[equal[0]] = equal[1];
        found[word] = equal[0];
        continue;
      }
      const match = matches?.get(word);
      if (!match || match.noul <= NOUL_NO) {
        missing.push(word);
        continue;
      }
      const [label, value] = observed[Number(match.key) - 1];
      if (match.noul >= NOUL_YES) {
        fields[label] = value;
        found[word] = label;
      } else uncertain.push({ field: word, label, value });
    }
    const unsure = [...missing, ...uncertain.map((u) => u.field)];
    let snippet = "";
    const blocks = unsure.length ? textBlocks({ text: detail.text } as Page) : [];
    if (blocks.length) {
      // The question's state holds the plan only, so the list page stands for the page.
      const keys = await judge.selectBlocks(listPage, plan, unsure.join(", "), blocks);
      recorder.flushCalls(judge);
      snippet = blocks
        .filter((block) => keys.has(block.key))
        .map((block) => block.text)
        .join("\n---\n")
        .slice(0, SNIPPET_CHARS);
    }
    return {
      fields,
      ...(Object.keys(found).length ? { field_labels: found } : {}),
      ...(missing.length ? { missing_fields: missing } : {}),
      ...(uncertain.length ? { uncertain_fields: uncertain } : {}),
      ...(snippet ? { snippet } : {}),
    };
  };
}
