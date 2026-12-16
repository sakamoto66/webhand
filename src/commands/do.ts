/** `webhand do`: unified goal-driven Jev execution (auto-session, auto-playbook, DOM + Vision fallback). */

import type { Item } from "../core/types.ts";
import { compactJson } from "../mcp/format.ts";
import { executeDo } from "../service/do.ts";
import type { DoInput, SessionMode } from "../service/types.ts";
import { CliExit, OK, print } from "./context.ts";
import { parseKv } from "./kv.ts";
import type { CommandDef } from "./types.ts";

function parseItems(raw: unknown): Item[] | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new CliExit(`--items must be a JSON array: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(parsed)) throw new CliExit("--items must be a JSON array of item objects");
  return parsed as Item[];
}

export const doCommand: CommandDef = {
  name: "do",
  session: "required",
  spec: () => ({
    help: "Run Jev autonomously toward a browser goal (DOM + Vision fallback)",
    options: [
      { name: "id", type: "string", default: "default", help: "Session id" },
      { name: "goal", type: "string", help: "Goal ending in a visible stopping state" },
      { name: "url", type: "string", help: "URL to open" },
      {
        name: "items",
        type: "string",
        help: "Checklist items as a JSON array (id, what, done_when, requires, kind, actor, type)",
      },
      { name: "step", type: "string", multiple: true, help: "Ordered step hint" },
      { name: "value", type: "string", multiple: true, metavar: "LABEL=VALUE", help: "Typed value for Jev" },
      { name: "file", type: "string", multiple: true, metavar: "LABEL=PATH", help: "Upload file for Jev" },
      { name: "playbook", type: "string", help: "Approved playbook id" },
      { name: "param", type: "string", multiple: true, metavar: "KEY=VALUE", help: "Playbook parameter" },
      { name: "allow-draft", type: "boolean", default: false, help: "Allow trial run of a draft playbook" },
      { name: "mode", type: "string", choices: ["normal", "read_only", "explore"], help: "Safety mode" },
      { name: "allow-domain", type: "string", multiple: true, help: "Allowed hostnames" },
      { name: "allow-control", type: "string", multiple: true, help: "User-approved button name in read_only mode" },
      { name: "expect", type: "string", multiple: true, help: "Self-verify claim before reporting done" },
      { name: "compare", type: "string", help: "Compare a list by criterion and act on best" },
      { name: "collect", type: "string", help: "Collect every item in a list matching condition" },
      { name: "more", type: "string", help: "Control label to load more items during compare/collect" },
      { name: "focus", type: "string", multiple: true, help: "Page regions to focus on" },
      { name: "skip", type: "string", multiple: true, help: "Page regions to skip" },
      { name: "read", type: "string", multiple: true, help: "Read layer kinds (text/table/list/outline/link/none)" },
      { name: "note", type: "string", help: "Guidance to continue after escalate/stuck" },
      { name: "restart", type: "boolean", default: false, help: "Restart attempt from start_url" },
      { name: "human-done", type: "boolean", default: false, help: "Resume after a human step" },
      { name: "profile", type: "string", help: "Saved webhand Chrome profile name" },
      { name: "auth", type: "string", help: "Saved login name for a new session" },
      { name: "headed", type: "boolean", default: false, help: "Show Chrome window" },
      { name: "engine", type: "string", help: "Browser engine override" },
      { name: "chrome", type: "string", choices: ["auto", "linux", "windows"], help: "Chrome host" },
      { name: "har", type: "string", help: "Record HTTP Archive to this path" },
      { name: "screenshots", type: "boolean", default: false, help: "Save step PNG screenshots beside log" },
      { name: "download-dir", type: "string", help: "Directory for downloaded files" },
      { name: "max-actions", type: "int", help: "Max actions per attempt" },
      { name: "max-total-actions", type: "int", help: "Total action budget for explore mode" },
      { name: "recover", type: "boolean", default: false, help: "Allow tactical recovery before STUCK" },
      { name: "close", type: "boolean", default: false, help: "Auto-close session if status is done" },
    ],
  }),
  async run(args) {
    const listMode = args.compare
      ? { kind: "compare" as const, criterion: String(args.compare), ...(args.more ? { more: String(args.more) } : {}) }
      : args.collect
        ? {
            kind: "collect" as const,
            criterion: String(args.collect),
            ...(args.more ? { more: String(args.more) } : {}),
          }
        : undefined;

    const input: DoInput = {
      session: args.id,
      goal: args.goal,
      url: args.url,
      items: parseItems(args.items),
      steps: args.step?.length ? args.step : undefined,
      values: parseKv(args.value, "value"),
      files: parseKv(args.file, "file"),
      playbook: args.playbook,
      params: parseKv(args.param, "param"),
      allow_draft: Boolean(args.allow_draft),
      mode: args.mode as SessionMode | undefined,
      allow_domains: args.allow_domain?.length ? args.allow_domain : undefined,
      allow_controls: args.allow_control?.length ? args.allow_control : undefined,
      expect: args.expect?.length ? args.expect : undefined,
      list_mode: listMode,
      focus: args.focus?.length ? args.focus : undefined,
      skip: args.skip?.length ? args.skip : undefined,
      read: args.read?.length ? args.read : undefined,
      note: args.note,
      restart: Boolean(args.restart),
      human_done: Boolean(args.human_done),
      profile: args.profile,
      auth: args.auth,
      headed: Boolean(args.headed),
      engine: args.engine,
      chrome: args.chrome,
      har: args.har ?? undefined,
      screenshots: args.screenshots ? true : undefined,
      download_dir: args.download_dir,
      max_actions: args.max_actions,
      max_total_actions: args.max_total_actions,
      recover: Boolean(args.recover),
      close: Boolean(args.close),
    };

    const result = await executeDo(input);
    print(compactJson(result));
    return result.exit_code ?? OK;
  },
};
