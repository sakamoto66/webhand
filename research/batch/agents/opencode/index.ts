/** OpenCode: its own ACP server (`opencode acp`), with MCP pinning and optional guard rules in opencode.json. */

import { execFileSync } from "node:child_process";
import type { AgentAdapter, McpServerSpec, RunFile, TaskGuard } from "../../types.ts";
import { denyRules } from "../rules.ts";
import { plainIsolation } from "../shared.ts";

/**
 * OpenCode reads `<working directory>/opencode.json`. A path inside the working directory is matched relative to it
 * and one outside it as an absolute path, and the guard's paths are outside it. `read` and `bash` rules stop the read
 * tool and shell commands; the grep and glob tools only ask `external_directory` about the folder they search, so the
 * guard's folders are denied there too. Only denials are written, so everything else is as it was. A search of a
 * folder above the guard's, or of the answer file itself, is not stopped (tried on opencode 2.4.5).
 * When `mcp` is provided, `mcp.servers.<name>` overrides any user-global server with the same name.
 */
function runFiles(_dir: string, guard: TaskGuard | null, mcp: McpServerSpec | null): RunFile[] {
  if (!guard && !mcp) return [];
  const config: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
  if (guard) {
    const rules = denyRules(guard);
    const deny = (patterns: string[]) => Object.fromEntries(patterns.map((pattern) => [pattern, "deny"]));
    const folders = guard.folders.flatMap((folder) => [folder, `${folder}/*`]);
    config.permission = {
      read: deny([...guard.files, ...folders, ...guard.commands.map((pattern) => `*${pattern.glob}`)]),
      bash: deny([...rules.commands, ...guard.commands.map((pattern) => pattern.glob)].map((one) => `*${one}*`)),
      external_directory: deny(folders),
    };
  }
  if (mcp) {
    config.mcp = {
      servers: {
        [mcp.name]: { type: "local", command: [mcp.command, ...mcp.args] },
      },
    };
  }
  return [{ path: "opencode.json", text: JSON.stringify(config) }];
}

/** The caller's selected OpenCode model in `provider/model#variant` form, for the child sessions. */
export function opencodeParentModel(env: Record<string, string | undefined> = process.env): string | null {
  const session = env.OPENCODE_SESSION_ID;
  if (!session) return null;
  try {
    const reply = JSON.parse(
      execFileSync("opencode", ["api", "get", `/api/session/${encodeURIComponent(session)}`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
    const model = reply.data?.model;
    if (typeof model?.id !== "string" || typeof model.providerID !== "string") return null;
    const variant = typeof model.variant === "string" && model.variant !== "default" ? `#${model.variant}` : "";
    return `${model.providerID}/${model.id}${variant}`;
  } catch {
    return null;
  }
}

export const opencode: AgentAdapter = {
  name: "opencode",
  // No default: the child uses the model the caller has selected, and none is passed when the caller names none.
  defaultModel: null,
  callerModel: (deps) => deps.parentModel(),
  confirmed: false,
  mcp: "host",
  profile: () => "full",
  launch: (deps) => {
    const bin = deps.which("opencode");
    if (!bin) throw new Error("opencode is not on PATH");
    return {
      args: ["--agent", `${bin} acp`],
      adapter: "opencode acp",
      pinned: false,
      host: deps.hostVersion("opencode"),
    };
  },
  runFiles,
  detect: {
    env: (env) => Boolean(env.OPENCODE || env.OPENCODE_SESSION_ID),
    process: /^opencode(?:-.*)?$/,
  },
  isolation: plainIsolation(
    "opencode",
    "permission.read and permission.bash deny rules in the run's opencode.json",
    "wiz-browser MCP server is pinned to the run's research wrapper in the run's opencode.json",
  ),
};
