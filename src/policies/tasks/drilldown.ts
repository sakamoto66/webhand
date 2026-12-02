/** The drilldown tasks: which link opens a row's item, and which observed field name each of the user's words means. */

import type { FieldMatch, LabelView, LinkView } from "../../scans/drilldown.ts";
import { type Json, validateChoice, validateNoul } from "../jev-client.ts";
import {
  DETAIL_LINK_CHOICE,
  DETAIL_LINK_EXISTS,
  DETAIL_LINK_RULES,
  FIELD_CHOICE,
  FIELD_EXISTS,
  FIELD_RULES,
} from "../prompts.ts";

/** The drilldown link questions: whether the row has a detail link, and which. A lone link needs no choice. */
export function buildDetailLink(links: LinkView[]): Record<string, unknown> {
  const questions: Record<string, unknown> = {
    has_detail_link: { type: "noul", instructions: { question: DETAIL_LINK_EXISTS, rules: DETAIL_LINK_RULES } },
  };
  if (links.length > 1) {
    questions.detail_link = {
      type: "choice",
      criteria: new Map(links.map((link) => [link.key, `[${link.key}] ${link.name || "(no name)"} → ${link.path}`])),
      instructions: { question: DETAIL_LINK_CHOICE, rules: DETAIL_LINK_RULES },
    };
  }
  return questions;
}

export function parseDetailLink(answers: Json, links: LinkView[]): { key: string; noul: number } {
  const noul = validateNoul(answers.has_detail_link);
  const keys = links.map((link) => link.key);
  const key = links.length > 1 ? validateChoice(answers.detail_link ?? {}, keys).choice : keys[0];
  return { key, noul };
}

/**
 * The drilldown field questions, for each word of --fields (numbered from 1): whether a field name fits it, and which.
 * A lone name needs no choice.
 */
export function buildFieldMatch(wanted: string[], labels: LabelView[]): Record<string, unknown> {
  const questions: Record<string, unknown> = {};
  wanted.forEach((word, i) => {
    questions[`field_${i + 1}_exists`] = {
      type: "noul",
      instructions: { question: FIELD_EXISTS, user_field: word, rules: FIELD_RULES },
    };
    if (labels.length > 1) {
      questions[`field_${i + 1}`] = {
        type: "choice",
        criteria: new Map(labels.map((item) => [item.key, `[${item.key}] ${item.label}`])),
        instructions: { question: FIELD_CHOICE, user_field: word, rules: FIELD_RULES },
      };
    }
  });
  return questions;
}

export function parseFieldMatch(answers: Json, wanted: string[], labels: LabelView[]): Map<string, FieldMatch> {
  const keys = labels.map((item) => item.key);
  return new Map(
    wanted.map((word, i) => {
      const noul = validateNoul(answers[`field_${i + 1}_exists`]);
      const key = labels.length > 1 ? validateChoice(answers[`field_${i + 1}`] ?? {}, keys).choice : keys[0];
      return [word, { key, noul }];
    }),
  );
}
