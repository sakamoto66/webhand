/**
 * `browser_playbook` / `webhand playbook`: unified experience management (Playbooks + Site Memory + interactive recording).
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
import type { PlaybookAction, PlaybookInput, PlaybookResult } from "./types.ts";

function handleList(): PlaybookResult {
  const memory = new SiteMemory(undefined, memoryUseEnabled());
  return {
    action: "list",
    playbooks: listPlaybooks().map((pb) => ({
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

function handleGet(input: PlaybookInput): PlaybookResult {
  if (!input.id) throw new CliExit('`id` is required for action="get".');
  const pb = loadPlaybook(input.id);
  if (!pb) throw new CliExit(`Playbook not found: ${input.id}`);
  return { action: "get", playbook: pb };
}

function inferDomains(startUrl: string, given?: string[]): string[] {
  const domains = [...(given ?? [])];
  if (domains.length || !startUrl) return domains;
  try {
    const host = new URL(startUrl).host;
    if (host) domains.push(host);
  } catch {
    // Ignore relative URL
  }
  return domains;
}

function handleSave(input: PlaybookInput): PlaybookResult {
  if (!input.id) throw new CliExit('`id` is required for action="save".');
  const id = validatePlaybookId(input.id);
  const scope = input.scope ?? "project";
  const spec = input.from_session
    ? (() => {
        const state = requireActiveSession(input.session);
        return distillFromHistory({
          id,
          title: input.title || state.plan?.goal || id,
          startUrl: input.start_url || state.start_url || state.page?.url || "",
          history: state.history ?? [],
          valueLabels: (state.plan?.values ?? []).map((v: { label: string }) => v.label),
          facts: input.facts ?? state.plan?.service?.facts ?? [],
          checks: input.checks ?? [],
          mode: input.mode ?? (state.read_only ? "read_only" : "normal"),
        });
      })()
    : {
        id,
        title: input.title ?? id,
        status: "draft" as const,
        domains: inferDomains(input.start_url ?? "", input.domains),
        start_url: input.start_url ?? "",
        mode: input.mode ?? ("normal" as const),
        facts: input.facts ?? [],
        params: input.params ?? {},
        steps: input.steps ?? [],
        checks: input.checks ?? [],
      };
  const saved = savePlaybook(spec, scope);
  return {
    action: "save",
    playbook: saved,
    note: `Saved draft playbook "${saved.id}" to ${saved.path}. Review and approve it before normal reuse.`,
  };
}

function handleApprove(input: PlaybookInput): PlaybookResult {
  if (!input.id) throw new CliExit('`id` is required for action="approve".');
  const approved = approvePlaybook(input.id);
  return { action: "approve", playbook: approved, note: `Playbook "${approved.id}" is now approved.` };
}

function handleMemory(input: PlaybookInput): PlaybookResult {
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
  if (input.host) return { action: "memory", memory: { host: input.host, lines: memory.describe(input.host) } };
  return { action: "memory", memory: { hosts: memory.hosts() } };
}

async function handleRecord(input: PlaybookInput): Promise<PlaybookResult> {
  if (!input.id || !input.url) throw new CliExit('`id` and `url` are required for action="record".');
  const id = validatePlaybookId(input.id);
  const { record } = await import("../record.ts");
  const log = defaultLog(`record-${id.replace(/\//g, "-")}`);
  const recorder = new Recorder(log);
  const chromeState = await session.startChrome({
    headed: true,
    profile: input.profile ?? null,
    engine: resolveEngine({ chrome: input.chrome, headed: true, profile: input.profile ?? null }),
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

const PLAYBOOK_HANDLERS: Record<PlaybookAction, (input: PlaybookInput) => PlaybookResult | Promise<PlaybookResult>> = {
  list: handleList,
  get: handleGet,
  save: handleSave,
  approve: handleApprove,
  memory: handleMemory,
  record: handleRecord,
};

export async function executePlaybook(input: PlaybookInput): Promise<PlaybookResult> {
  const handler = PLAYBOOK_HANDLERS[input.action];
  if (!handler) throw new CliExit(`Unknown playbook action: ${input.action}`);
  return await handler(input);
}
