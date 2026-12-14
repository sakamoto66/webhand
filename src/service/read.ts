/**
 * `browser_read` / `webhand read`: compact page reading, element search (`find`), deterministic extraction,
 * list-to-detail drilldown, and Jev Vision Q&A (zero image tokens to host LLM).
 */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { CliExit, EXTRACT_PARTIAL, OK } from "../commands/context.ts";
import { writeFileAtomic } from "../core/fs.ts";
import { Recorder } from "../core/metrics.ts";
import * as extract from "../extract/index.ts";
import { JevPolicy } from "../policies/jev.ts";
import type { Collector } from "../scans/collect.ts";
import {
  DEFAULT_MAX_ITEMS,
  drilldownScan,
  type FieldJudge,
  HARD_MAX_ITEMS,
  type LinkChooser,
} from "../scans/drilldown.ts";
import { loadMore } from "../scans/more.ts";
import * as session from "../storage/session.ts";
import { attachDriver, compactElements, compactPageText, createPolicy, requireActiveSession } from "./runtime.ts";
import type { ReadInput, ReadResult } from "./types.ts";

export async function executeRead(input: ReadInput): Promise<ReadResult> {
  const state = requireActiveSession(input.session);
  const sid = session.id();
  const mode = input.mode ?? "summary";
  const view = input.read_kinds?.length ? { ...(state.view ?? {}), read: input.read_kinds } : state.view;
  const { driver, release } = await attachDriver(state, null, view);

  try {
    state.page = await driver.observe();
    session.save(state);

    const base = {
      session: sid,
      url: String(state.page?.url ?? ""),
      title: String(state.page?.title ?? ""),
      mode,
    };

    if (mode === "summary") {
      const regions = Array.isArray(state.page?.regions)
        ? state.page.regions.map((r: { key?: string; actions?: number }) => `${r.key ?? "?"}(${r.actions ?? 0})`)
        : undefined;
      return {
        ...base,
        text: compactPageText(state.page),
        ...(regions?.length ? { regions } : {}),
        exit_code: OK,
      };
    }

    if (mode === "elements") {
      const { items, total } = compactElements(state.page, { all: input.all, query: input.query });
      return {
        ...base,
        elements: items,
        total_elements: total,
        exit_code: OK,
      };
    }

    if (mode === "extract") {
      const kind = input.kind ?? "table";
      const raw = (await driver.evaluate(extract.expression(kind, input.within ?? null))) as extract.Raw;
      const options: extract.Options = {
        within: input.within ?? null,
        columns: input.columns?.length ? input.columns : null,
        index: input.table ?? null,
        rows: input.rows ?? "raw",
        expectCount: input.expect_count ?? null,
      };
      const built = extract.build(kind, raw, options);
      const format = input.format ?? "json";
      const formatted = extract.format(built, format);
      let outPath: string | undefined;
      if (input.out) {
        outPath = resolve(input.out);
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileAtomic(outPath, `${formatted}\n`);
      }
      return {
        ...base,
        extraction: {
          result: built.result,
          count: built.count,
          columns: built.columns,
          missing_columns: built.missingColumns,
          notes: built.notes,
          ...(format === "json"
            ? { records: built.records.map((r) => ({ _source: r.source, ...r.values })) }
            : { formatted }),
          ...(outPath ? { out: outPath } : {}),
        },
        exit_code: built.result === "COMPLETE" ? OK : EXTRACT_PARTIAL,
      };
    }

    if (mode === "drilldown") {
      const policy = createPolicy();
      const recorder = new Recorder(state.log);
      try {
        const more = input.more
          ? loadMore(
              driver,
              policy as unknown as Parameters<typeof loadMore>[1],
              state.plan,
              input.more,
              recorder,
              state.plan.attempt ?? 1,
            )
          : null;
        const maxItems = Math.min(HARD_MAX_ITEMS, Math.max(1, input.max_items ?? DEFAULT_MAX_ITEMS));
        const res = await drilldownScan(
          driver,
          policy as unknown as Collector,
          state.plan,
          {
            match: input.match ?? null,
            linkText: input.link_text ?? null,
            linkChooser: policy as unknown as LinkChooser,
            fields: input.fields ?? null,
            fieldJudge: policy as unknown as FieldJudge,
            maxItems,
            allowedDomains: state.allowed_domains ?? null,
            loadMore: more,
            attempt: state.plan.attempt ?? 1,
          },
          recorder,
        );
        return {
          ...base,
          drilldown: {
            matched: res.matched,
            visited: res.visited,
            items: res.items,
            notes: res.truncated ? ["truncated at max_items"] : [],
          },
          exit_code: OK,
        };
      } finally {
        recorder.close();
        if (policy instanceof JevPolicy) await policy.close();
        else await policy.close?.();
      }
    }

    if (mode === "visual") {
      if (!input.question?.trim()) {
        throw new CliExit('`question` is required for mode="visual".');
      }
      if (!driver.screenshotJpeg) {
        throw new CliExit("Current browser engine does not support JPEG screenshots for visual queries.");
      }
      const policy = createPolicy();
      const recorder = new Recorder(state.log);
      try {
        if (!policy.askVisual) {
          throw new CliExit("Active policy does not support visual queries.");
        }
        const jpeg = await driver.screenshotJpeg(70);
        const ans = await policy.askVisual(jpeg, input.question.trim(), input.choices);
        recorder.flushCalls(policy);
        const answer = ans.choice !== undefined ? ans.choice : (ans.noul ?? 0) >= 0.5;
        return {
          ...base,
          visual: {
            answer,
            confidence: ans.confidence,
            ...(ans.noul !== undefined ? { noul: ans.noul } : {}),
          },
          exit_code: OK,
        };
      } finally {
        recorder.close();
        if (policy instanceof JevPolicy) await policy.close();
        else await policy.close?.();
      }
    }

    throw new CliExit(`Unknown read mode: ${mode}`);
  } finally {
    await release();
  }
}
