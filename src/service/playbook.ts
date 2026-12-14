/**
 * `browser_playbook` / `webhand playbook`: unified experience management (Playbooks + Site Memory v2 + interactive recording).
 */

import { CliExit } from "../commands/context.ts";
import { Recorder } from "../core/metrics.ts";
import { memoryUseEnabled, SiteMemory } from "../storage/memory.ts";
import {
  approvePlaybook,
  distillFromHistory,
  listPlaybooks,
  loadPlaybook,
  savePlaybook,
  validatePlaybookId,
} from "../storage/playbook.ts";
import * as session from "../storage/session.ts";
import { defaultLog, requireActiveSession, resolveEngine } from "./runtime.ts";
import type { PlaybookInput, PlaybookResult } from "./types.ts";

export async function executePlaybook(input: PlaybookInput): Promise<PlaybookResult> {
  if (input.action === "list") {
    const all = listPlaybooks();
    const memory = new SiteMemory(undefined, memoryUseEnabled());
    return {
      action: "list",
      playbooks: all.map((pb) => ({
        id: pb.id,
        title: pb.title,
        status: pb.status,
        mode: pb.mode,
        domains: pb.domains,
        params: Object.keys(pb.params),
        checks: pb.checks.length,
        scope: pb.scope,
      })),
      memory: { hosts: memory.hosts() },
    };
  }

  if (input.action === "get") {
    if (!input.id) throw new CliExit('`id` is required for action="get".');
    const pb = loadPlaybook(input.id);
    if (!pb) throw new CliExit(`Playbook not found: ${input.id}`);
    return { action: "get", playbook: pb };
  }

  if (input.action === "save") {
    if (!input.id) throw new CliExit('`id` is required for action="save".');
    const id = validatePlaybookId(input.id);
    const scope = input.scope ?? "project";
    if (input.from_session) {
      const state = requireActiveSession(input.session);
      const spec = distillFromHistory({
        id,
        title: input.title || state.plan?.goal || id,
        startUrl: input.start_url || state.start_url || state.page?.url || "",
        history: state.history ?? [],
        valueLabels: (state.plan?.values ?? []).map((v: { label: string }) => v.label),
        facts: input.facts ?? state.plan?.service?.facts ?? [],
        checks: input.checks ?? [],
        mode: input.mode ?? (state.read_only ? "read_only" : "normal"),
      });
      const saved = savePlaybook(spec, scope);
      return {
        action: "save",
        playbook: saved,
        note: `Saved draft playbook "${saved.id}" to ${saved.path}. Review and approve it before normal reuse.`,
      };
    }
    const startUrl = input.start_url ?? "";
    const domains = input.domains ?? [];
    if (!domains.length && startUrl) {
      try {
        const host = new URL(startUrl).host;
        if (host) domains.push(host);
      } catch {
        // Ignore relative URL
      }
    }
    const saved = savePlaybook(
      {
        id,
        title: input.title ?? id,
        status: "draft",
        domains,
        start_url: startUrl,
        mode: input.mode ?? "normal",
        facts: input.facts ?? [],
        params: input.params ?? {},
        steps: input.steps ?? [],
        checks: input.checks ?? [],
      },
      scope,
    );
    return {
      action: "save",
      playbook: saved,
      note: `Saved draft playbook "${saved.id}" to ${saved.path}. Review and approve it before normal reuse.`,
    };
  }

  if (input.action === "approve") {
    if (!input.id) throw new CliExit('`id` is required for action="approve".');
    const approved = approvePlaybook(input.id);
    return {
      action: "approve",
      playbook: approved,
      note: `Playbook "${approved.id}" is now approved.`,
    };
  }

  if (input.action === "memory") {
    const memory = new SiteMemory(undefined, memoryUseEnabled());
    if (input.clear) {
      const removed = memory.forget(input.host ?? null);
      return {
        action: "memory",
        memory: { removed },
        note: input.host
          ? `Cleared site memory for ${input.host} (${removed} file).`
          : `Cleared all site memory (${removed} files).`,
      };
    }
    if (input.host) {
      return {
        action: "memory",
        memory: { host: input.host, lines: memory.describe(input.host) },
      };
    }
    return {
      action: "memory",
      memory: { hosts: memory.hosts() },
    };
  }

  if (input.action === "record") {
    if (!input.id || !input.url) throw new CliExit('`id` and `url` are required for action="record".');
    const id = validatePlaybookId(input.id);
    const { record } = await import("../record.ts");
    const log = defaultLog(`record-${id.replace(/\//g, "-")}`);
    const recorder = new Recorder(log);
    const chromeState = await session.startChrome({
      headed: true,
      profile: input.profile ?? null,
      engine: resolveEngine({ chrome: input.chrome }),
    });
    try {
      const { Browser } = await import("../browser/index.ts");
      const browser = await Browser.open(null, { port: chromeState.port, rememberTab: false });
      try {
        await record(browser, input.url, recorder, () => false);
      } finally {
        await browser.close().catch(() => {});
      }
    } finally {
      recorder.close();
      await session.stopChrome(chromeState).catch(() => {});
    }
    return {
      action: "record",
      record_log: log,
      note: `Recording finished (${log}). Convert it into a draft playbook with playbook save.`,
    };
  }

  throw new CliExit(`Unknown playbook action: ${input.action}`);
}
