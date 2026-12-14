/** The read-only tasks: select a page's answer blocks, and score noul questions. */

import { MATCH, NO } from "../../scans/collect.ts";
import { type Json, validateNoul } from "../jev-client.ts";
import { BLOCK_SELECT_RULES } from "../prompts.ts";

/** Parallel relevance questions for selecting answer blocks from a read-only page. */
export function buildBlockSelect(query: string, blocks: { key: string; text: string }[]): Record<string, unknown> {
  const questions: Record<string, unknown> = {};
  for (const block of blocks) {
    questions[`block_${block.key}`] = {
      type: "choice",
      criteria: new Map([
        [MATCH, `Relevant to: ${query}`],
        [NO, "Not relevant (chrome, navigation, or unrelated content)"],
      ]),
      instructions: { query, block: block.text, rules: BLOCK_SELECT_RULES },
    };
  }
  return questions;
}

/** Parallel noul (0..1 probability) questions, evaluated independently against a shared state. */
export function buildNoulQuestions(
  items: { key: string; instructions: unknown; criteria?: unknown }[],
): Record<string, unknown> {
  const questions: Record<string, unknown> = {};
  for (const item of items) {
    questions[item.key] = {
      type: "noul",
      instructions: item.instructions,
      ...(item.criteria ? { criteria: item.criteria } : {}),
    };
  }
  return questions;
}

export function parseNouls(answers: Json, items: { key: string }[]): Map<string, number> {
  const scores = new Map<string, number>();
  for (const item of items) scores.set(item.key, validateNoul(answers[item.key]));
  return scores;
}
