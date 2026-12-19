/** `wiz-browser mcp`: starts the MCP stdio server exposing wiz-browser's 7 compact browser tools. */

import { resolveSidecarScript } from "../ipc/sidecar.ts";
import { runMcpStdioServer } from "../mcp/server.ts";
import { OK } from "./context.ts";
import type { CommandDef } from "./types.ts";

export const mcpCommand: CommandDef = {
  name: "mcp",
  spec: () => ({
    help: "Start the MCP stdio server for coding agents (Claude Code, Antigravity, Codex)",
    options: [],
  }),
  async run() {
    await runMcpStdioServer({ worker: { script: resolveSidecarScript(import.meta.url, "../mcp/worker") } });
    return OK;
  },
};
