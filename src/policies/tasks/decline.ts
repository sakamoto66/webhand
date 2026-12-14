/** The question asked before an ESCALATE reaches the host: which control declines what the page asks for. */

import { type Json, validateChoice, validateNoul } from "../jev-client.ts";
import { DECLINE_CHOICE, DECLINE_EXISTS, DECLINE_RULES } from "../prompts.ts";

export interface DeclineAnswer {
  key: string;
  /** How likely one of the listed controls declines without doing anything irreversible. */
  noul: number;
}

export function buildDecline(controls: { key: string; label: string }[]): Record<string, unknown> {
  const criteria = new Map<string, string>();
  for (const { key, label } of controls) criteria.set(key, `[${key}] ${label}`);
  return {
    decline: { type: "choice", criteria, instructions: { question: DECLINE_CHOICE, rules: DECLINE_RULES } },
    exists: { type: "noul", instructions: { question: DECLINE_EXISTS, rules: DECLINE_RULES } },
  };
}

export function parseDecline(answers: Json, controls: { key: string }[]): DeclineAnswer {
  const keys = controls.map((control) => control.key);
  return { key: validateChoice(answers.decline ?? {}, keys).choice, noul: validateNoul(answers.exists) };
}
