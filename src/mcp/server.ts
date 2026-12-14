/**
 * webhand MCP stdio server (`webhand mcp`).
 * Keeps browser sessions alive in-process across tool calls and cleans up throwaway browsers on exit.
 */

import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { closeAllPersistentSessions, enablePersistentMode } from "../service/index.ts";
import { compactJson } from "./format.ts";
import { dispatchMcpTool, MCP_TOOLS, SERVER_INSTRUCTIONS } from "./tools.ts";

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version?: string;
    };
    return pkg.version ?? "1.0.0";
  } catch {
    return "1.0.0";
  }
}

export function createMcpServer(): Server {
  const server = new Server(
    { name: "webhand", version: packageVersion() },
    {
      capabilities: { tools: {} },
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    try {
      const result = await dispatchMcpTool(name, (rawArgs ?? {}) as Record<string, unknown>);
      return {
        content: [{ type: "text", text: compactJson(result) }],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  });

  return server;
}

export async function runMcpStdioServer(): Promise<void> {
  enablePersistentMode(true);
  const server = createMcpServer();
  const transport = new StdioServerTransport();

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await closeAllPersistentSessions().catch(() => {});
    await server.close().catch(() => {});
  };

  process.once("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.stdin.once("end", () => {
    void shutdown();
  });

  await server.connect(transport);
}
