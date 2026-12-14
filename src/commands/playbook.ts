/**
 * `webhand playbook`: manage Playbooks, Site Memory v2, interactive recording, and CSV/JSON batch runs
 * (`webhand playbook run <id> --input data.csv`).
 */

import { compactJson } from "../mcp/format.ts";
import { executeDo } from "../service/do.ts";
import { executePlaybook } from "../service/playbook.ts";
import type { PlaybookAction } from "../service/types.ts";
import { loadBatchInputRows, type PlaybookMode, type PlaybookScope } from "../storage/playbook.ts";
import { CliExit, OK, print } from "./context.ts";
import { parseKv } from "./kv.ts";
import type { CommandDef } from "./types.ts";

export const playbookCommand: CommandDef = {
  name: "playbook",
  session: (args) => Boolean(args.from_session),
  spec: () => ({
    help: "List, view, save, approve, record, batch-run playbooks, or inspect/clear site memory",
    positionals: [
      { name: "action", choices: ["list", "get", "save", "approve", "record", "memory", "run"] },
      { name: "target", optional: true },
    ],
    options: [
      { name: "id", type: "string", default: "default", help: "Session id (for --from-session or run)" },
      { name: "scope", type: "string", choices: ["project", "user"], help: "Save scope" },
      { name: "from-session", type: "boolean", default: false, help: "Distill a draft playbook from active session" },
      { name: "title", type: "string", help: "Playbook title" },
      { name: "url", type: "string", help: "Start URL (for save/record)" },
      { name: "domain", type: "string", multiple: true, help: "Allowed domain" },
      { name: "mode", type: "string", choices: ["normal", "read_only"], help: "Playbook safety mode" },
      { name: "fact", type: "string", multiple: true, help: "Service fact" },
      {
        name: "param",
        type: "string",
        multiple: true,
        metavar: "KEY=DESC",
        help: "Parameter description or run value",
      },
      { name: "step", type: "string", multiple: true, help: "Ordered step" },
      { name: "check", type: "string", multiple: true, help: "Built-in verification check" },
      { name: "input", type: "string", help: "CSV or JSON rows file for `playbook run <id> --input FILE`" },
      { name: "allow-draft", type: "boolean", default: false, help: "Allow running a draft playbook" },
      { name: "profile", type: "string", help: "Saved Chrome profile name" },
      { name: "auth", type: "string", help: "Saved login name" },
      { name: "headed", type: "boolean", default: false, help: "Show Chrome window" },
      { name: "engine", type: "string", help: "Browser engine" },
      { name: "chrome", type: "string", choices: ["auto", "linux", "windows"], help: "Chrome host" },
      { name: "clear", type: "boolean", default: false, help: "Clear site memory (action=memory)" },
    ],
  }),
  async run(args) {
    if (args.action === "run") {
      if (!args.target) throw new CliExit("Playbook id is required: webhand playbook run <id> [--input FILE]");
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

    const result = await executePlaybook({
      action: args.action as PlaybookAction,
      id: args.action !== "memory" ? args.target : undefined,
      host: args.action === "memory" ? args.target : undefined,
      session: args.id,
      scope: args.scope as PlaybookScope | undefined,
      from_session: Boolean(args.from_session),
      title: args.title,
      start_url: args.url,
      url: args.url,
      domains: args.domain?.length ? args.domain : undefined,
      mode: args.mode as PlaybookMode | undefined,
      facts: args.fact?.length ? args.fact : undefined,
      params: parseKv(args.param, "param"),
      steps: args.step?.length ? args.step : undefined,
      checks: args.check?.length ? args.check : undefined,
      profile: args.profile,
      chrome: args.chrome,
      clear: Boolean(args.clear),
    });
    print(compactJson(result));
    return OK;
  },
};
