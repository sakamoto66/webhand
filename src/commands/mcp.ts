/** `wiz-browser mcp`: starts the MCP stdio server exposing wiz-browser's 7 compact browser tools. */

import { runMcpStdioServer } from "../mcp/server.ts";
import { OK } from "./context.ts";
import type { CommandDef } from "./types.ts";

export const mcpCommand: CommandDef = {
  name: "mcp",
  session: "none",
  spec: () => ({
    help: "Start the MCP stdio server for coding agents (Claude Code, Antigravity, Codex)",
    options: [],
  }),
  async run() {
    await runMcpStdioServer();
    return OK;
  },
};
