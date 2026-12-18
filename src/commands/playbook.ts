/**
 * `wiz-browser playbook`: manage Playbooks, Site Profiles (`_site.toml`), Site Memory,
 * interactive recording, 0.x migration, and CSV/JSON batch runs.
 */

import { compactJson } from "../mcp/format.ts";
import { executeDo } from "../service/do.ts";
import { executePlaybook } from "../service/playbook.ts";
import type { PlaybookAction } from "../service/types.ts";
import { loadBatchInputRows, type PlaybookMode, type PlaybookScope, type SitePage } from "../storage/playbook.ts";
import { CliExit, OK, print } from "./context.ts";
import { parseKv } from "./kv.ts";
import type { CommandDef } from "./types.ts";

export const playbookCommand: CommandDef = {
  name: "playbook",
  session: (args) => Boolean(args.from_session),
  spec: () => ({
    help: "List, view, save, approve, record, migrate, batch-run playbooks/sites, or inspect/clear site memory",
    positionals: [
      {
        name: "action",
        choices: [
          "list",
          "get",
          "save",
          "approve",
          "record",
          "record_start",
          "record_stop",
          "migrate",
          "memory",
          "run",
        ],
      },
      { name: "target", optional: true },
    ],
    options: [
      { name: "id", type: "string", default: "default", help: "Session id (for --from-session or run)" },
      { name: "kind", type: "string", choices: ["playbook", "site"], help: "Entry kind (playbook or site)" },
      { name: "scope", type: "string", choices: ["project", "user"], help: "Save or migrate scope" },
      { name: "from-session", type: "boolean", default: false, help: "Distill a draft playbook from active session" },
      { name: "from-log", type: "string", help: "Distill a draft playbook from a record or run JSONL log" },
      { name: "title", type: "string", help: "Playbook or site title" },
      { name: "description", type: "string", help: "Site description (for --kind site)" },
      { name: "url", type: "string", help: "Start/base URL (for save/record)" },
      { name: "domain", type: "string", multiple: true, help: "Matching hostname (does not restrict navigation)" },
      { name: "allow-domain", type: "string", multiple: true, help: "Enforced allowed hostname (opt-in)" },
      { name: "mode", type: "string", choices: ["normal", "read_only"], help: "Playbook safety mode" },
      { name: "viewport", type: "string", help: "Per-playbook/site viewport (WIDTHxHEIGHT)" },
      { name: "focus", type: "string", multiple: true, help: "Page regions to focus on" },
      { name: "skip", type: "string", multiple: true, help: "Page regions to skip" },
      { name: "fact", type: "string", multiple: true, help: "Service or playbook fact" },
      {
        name: "param",
        type: "string",
        multiple: true,
        metavar: "KEY=DESC",
        help: "Parameter description or run value",
      },
      { name: "step", type: "string", multiple: true, help: "Ordered step" },
      { name: "check", type: "string", multiple: true, help: "Built-in verification check" },
      {
        name: "page",
        type: "string",
        multiple: true,
        metavar: "URL=PURPOSE",
        help: "Known site page (for --kind site)",
      },
      { name: "login-required", type: "boolean", default: false, help: "Site requires sign-in (for --kind site)" },
      { name: "login-url", type: "string", help: "Login page URL (for --kind site)" },
      { name: "input", type: "string", help: "CSV or JSON rows file for `playbook run <id> --input FILE`" },
      { name: "allow-draft", type: "boolean", default: false, help: "Allow running a draft playbook" },
      { name: "save", type: "boolean", default: false, help: "Auto-save distilled draft playbook from recording" },
      { name: "max-minutes", type: "float", help: "Max recording duration in minutes (default: 30)" },
      { name: "dry-run", type: "boolean", default: false, help: "Preview migration without writing files" },
      { name: "keep-approved", type: "boolean", default: false, help: "Preserve approved status during migration" },
      { name: "profile", type: "string", help: "Saved Chrome profile name" },
      { name: "auth", type: "string", help: "Saved login name" },
      { name: "headed", type: "boolean", default: false, help: "Show Chrome window" },
      { name: "engine", type: "string", help: "Browser engine" },
      { name: "chrome", type: "string", choices: ["auto", "linux", "windows"], help: "Chrome host" },
      { name: "clear", type: "boolean", default: false, help: "Clear site memory (action=memory)" },
      {
        name: "lesson",
        type: "string",
        help: "A candidate lesson, with --url: `approve` makes it a fact, `memory --clear` rejects it",
      },
    ],
  }),
  async run(args) {
    if (args.action === "run") {
      if (!args.target) throw new CliExit("Playbook id is required: wiz-browser playbook run <id> [--input FILE]");
      const rows = args.input ? loadBatchInputRows(args.input) : [parseKv(args.param, "param") ?? {}];
      if (!rows.length) {
        print(compactJson({ action: "run", playbook: args.target, total: 0, results: [] }));
        return OK;
      }
      const results = [];
      for (let i = 0; i < rows.length; i++) {
        const res = await executeDo({
          session: rows.length > 1 ? `${args.id}-row-${i + 1}` : args.id,
          playbook: args.target,
          params: rows[i],
          allow_draft: Boolean(args.allow_draft),
          profile: args.profile,
          auth: args.auth,
          headed: Boolean(args.headed),
          engine: args.engine,
          chrome: args.chrome,
          close: true,
        });
        results.push({ row: i + 1, status: res.status, url: res.url, log: res.log });
      }
      print(compactJson({ action: "run", playbook: args.target, total: rows.length, results }));
      return OK;
    }

    const pageMap = parseKv(args.page, "page");
    const pages: SitePage[] | undefined = pageMap
      ? Object.entries(pageMap).map(([url, purpose]) => ({ url, purpose }))
      : undefined;
    const login =
      args.login_required || args.login_url
        ? { required: Boolean(args.login_required), ...(args.login_url ? { url: String(args.login_url) } : {}) }
        : undefined;

    const result = await executePlaybook({
      action: args.action as PlaybookAction,
      lesson: args.lesson ?? undefined,
      id: args.action !== "memory" ? args.target : undefined,
      kind: args.kind as "playbook" | "site" | undefined,
      host: args.action === "memory" ? args.target : undefined,
      session: args.id,
      scope: args.scope as PlaybookScope | undefined,
      from_session: Boolean(args.from_session),
      from_log: args.from_log,
      title: args.title,
      description: args.description,
      start_url: args.url,
      base_url: args.url,
      url: args.url,
      domains: args.domain?.length ? args.domain : undefined,
      allowed_domains: args.allow_domain?.length ? args.allow_domain : undefined,
      mode: args.mode as PlaybookMode | undefined,
      viewport: args.viewport,
      focus: args.focus?.length ? args.focus : undefined,
      skip: args.skip?.length ? args.skip : undefined,
      facts: args.fact?.length ? args.fact : undefined,
      params: parseKv(args.param, "param"),
      steps: args.step?.length ? args.step : undefined,
      checks: args.check?.length ? args.check : undefined,
      pages,
      login,
      save: args.action === "record" ? Boolean(args.save) : args.save ? true : undefined,
      max_minutes: args.max_minutes,
      dry_run: Boolean(args.dry_run),
      keep_approved: Boolean(args.keep_approved),
      profile: args.profile,
      chrome: args.chrome,
      clear: Boolean(args.clear),
    });
    print(compactJson(result));
    return OK;
  },
};
