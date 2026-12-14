/**
 * `browser_verify` / `webhand verify`: deterministic DOM checks + Jev Vision `visual:` checks +
 * Playbook regression tracking (`NEW FAIL`, `STILL FAILING`, `RECOVERED`).
 */

import * as check from "../check/index.ts";
import { CHECK_FAIL, CHECK_INCONCLUSIVE, CliExit, OK } from "../commands/context.ts";
import { Recorder } from "../core/metrics.ts";
import { JevPolicy } from "../policies/jev.ts";
import { fillParams, loadCheckRecord, loadPlaybook, type Playbook, saveCheckRecord } from "../storage/playbook.ts";
import * as session from "../storage/session.ts";
import { attachDriver, createPolicy, requireActiveSession } from "./runtime.ts";
import type { CheckItemResult, VerifyInput, VerifyResult } from "./types.ts";

const VISUAL_PREFIX = "visual:";

function classifyRegression(
  now: "PASS" | "FAIL" | "INCONCLUSIVE",
  previous: "PASS" | "FAIL" | "INCONCLUSIVE" | undefined,
  sameDigest: boolean,
): CheckItemResult["regression"] {
  if (!previous) return now === "FAIL" ? "NEW FAIL" : now;
  if (!sameDigest) return "CHANGED";
  if (now === "FAIL" && previous === "PASS") return "NEW FAIL";
  if (now === "FAIL" && previous === "FAIL") return "STILL FAILING";
  if (now === "PASS" && previous === "FAIL") return "RECOVERED";
  return now === "FAIL" ? "STILL FAILING" : now;
}

export async function executeVerify(input: VerifyInput): Promise<VerifyResult> {
  const state = requireActiveSession(input.session);
  const sid = session.id();

  let pb: Playbook | null = null;
  const rawChecks: string[] = [...(input.checks ?? [])];
  if (input.playbook) {
    pb = loadPlaybook(input.playbook);
    if (!pb) throw new CliExit(`Playbook not found: ${input.playbook}`);
    if (pb.status !== "approved" && !input.allow_draft) {
      throw new CliExit(`Playbook "${pb.id}" is draft. Approve it before verification/regression.`);
    }
    if (input.production && pb.mode !== "read_only") {
      throw new CliExit(`Playbook "${pb.id}" is not read_only and is refused with production=true.`);
    }
    const params = input.params ?? {};
    for (const c of pb.checks) rawChecks.push(fillParams(c, params));
  }

  if (!rawChecks.length) {
    throw new CliExit("No checks provided. Pass `checks` or a `playbook` with `checks`.");
  }

  const domChecks: string[] = [];
  const visualChecks: string[] = [];
  for (const c of rawChecks) {
    if (c.toLowerCase().startsWith(VISUAL_PREFIX)) {
      const claim = c.slice(VISUAL_PREFIX.length).trim();
      if (!claim) throw new CliExit(`Empty visual check: "${c}"`);
      visualChecks.push(claim);
    } else {
      domChecks.push(c);
    }
  }

  const view = input.read_whole ? { ...(state.view ?? {}), read: ["text"] } : state.view;
  const { driver, release } = await attachDriver(state, null, view);

  const items: CheckItemResult[] = [];
  try {
    state.page = await driver.observe();
    session.save(state);

    for (const raw of domChecks) {
      const parsed = check.parseExpectation(raw);
      const outcome = check.evaluate(state.page, parsed);
      items.push({
        check: raw,
        verdict: outcome.verdict,
        evidence: outcome.evidence || outcome.reason || "",
      });
    }

    if (visualChecks.length) {
      if (!driver.screenshotJpeg) {
        for (const claim of visualChecks) {
          items.push({
            check: `${VISUAL_PREFIX}${claim}`,
            verdict: "INCONCLUSIVE",
            evidence: "Engine does not support JPEG screenshots for visual checks",
          });
        }
      } else {
        const policy = createPolicy();
        const recorder = new Recorder(state.log);
        try {
          if (!policy.verifyVisualClaims) {
            for (const claim of visualChecks) {
              items.push({
                check: `${VISUAL_PREFIX}${claim}`,
                verdict: "INCONCLUSIVE",
                evidence: "Active policy does not support visual checks",
              });
            }
          } else {
            const jpeg = await driver.screenshotJpeg(70);
            const verdicts = await policy.verifyVisualClaims(jpeg, visualChecks);
            recorder.flushCalls(policy);
            for (const claim of visualChecks) {
              const v = verdicts.get(claim);
              const verdict = v?.verdict === "MET" ? "PASS" : v?.verdict === "NOT_MET" ? "FAIL" : "INCONCLUSIVE";
              items.push({
                check: `${VISUAL_PREFIX}${claim}`,
                verdict,
                evidence: v ? `Jev vision noul=${v.confidence.toFixed(2)}` : "no visual response",
              });
            }
          }
        } finally {
          recorder.close();
          if (policy instanceof JevPolicy) await policy.close();
          else await policy.close?.();
        }
      }
    }
  } finally {
    await release();
  }

  let overall: VerifyResult["overall"];
  if (pb) {
    const prev = loadCheckRecord(pb.id);
    const sameDigest = Boolean(prev && prev.digest === pb.digest);
    const nextResults: Record<string, "PASS" | "FAIL" | "INCONCLUSIVE"> = {};
    for (const item of items) {
      const prevVerdict = prev?.results[item.check];
      item.previous = prevVerdict;
      item.regression = classifyRegression(item.verdict, prevVerdict, sameDigest);
      nextResults[item.check] = item.verdict;
    }
    saveCheckRecord({
      id: pb.id,
      digest: pb.digest,
      timestamp: new Date().toISOString(),
      results: nextResults,
    });
    if (items.some((i) => i.regression === "NEW FAIL")) overall = "REGRESSION";
    else if (items.some((i) => i.verdict === "INCONCLUSIVE")) overall = "NOT CONFIRMED";
    else if (prev && !sameDigest) overall = "NOT CONFIRMED";
    else overall = "NO REGRESSION";
  } else {
    if (items.some((i) => i.verdict === "FAIL")) overall = "REJECT";
    else if (items.some((i) => i.verdict === "INCONCLUSIVE")) overall = "NOT CONFIRMED";
    else overall = "ACCEPT";
  }

  const exit_code = items.some((i) => i.verdict === "FAIL")
    ? CHECK_FAIL
    : items.some((i) => i.verdict === "INCONCLUSIVE")
      ? CHECK_INCONCLUSIVE
      : OK;

  return {
    session: sid,
    url: String(state.page?.url ?? ""),
    overall,
    items,
    ...(pb ? { playbook: pb.id } : {}),
    exit_code,
  };
}
