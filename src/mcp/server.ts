/**
 * webhand MCP stdio server (`webhand mcp`).
 * Keeps browser sessions alive in-process across tool calls and cleans up throwaway browsers on exit.
 */

import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { closeOpenSessionsForShutdown, enablePersistentMode, stopAllActiveRecordings } from "../service/index.ts";
import { compactJson } from "./format.ts";
import { getMcpPrompt, MCP_PROMPTS } from "./prompts.ts";
import { dispatchMcpTool, MCP_TOOLS, type McpToolHooks, SERVER_INSTRUCTIONS } from "./tools.ts";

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

export function createMcpServer(options?: { toolHooks?: McpToolHooks }): Server {
  const server = new Server(
    { name: "webhand", version: packageVersion() },
    {
      capabilities: { tools: {}, prompts: {} },
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: MCP_PROMPTS,
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    return getMcpPrompt(name, (rawArgs ?? {}) as Record<string, string>);
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    try {
      const result = await dispatchMcpTool(name, (rawArgs ?? {}) as Record<string, unknown>, options?.toolHooks);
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

export async function runMcpStdioServer(options?: { toolHooks?: McpToolHooks }): Promise<void> {
  enablePersistentMode(true);
  const server = createMcpServer(options);
  const transport = new StdioServerTransport();

  let shutdownPromise: Promise<void> | null = null;
  let resolveDone = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const onSignal = () => {
    void shutdown();
  };
  const onInputEnd = () => {
    void shutdown();
  };

  const cleanupListeners = () => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.stdin.off("end", onInputEnd);
    process.stdin.off("close", onInputEnd);
  };

  const shutdown = (): Promise<void> => {
    if (!shutdownPromise) {
      cleanupListeners();
      shutdownPromise = (async () => {
        try {
          await stopAllActiveRecordings().catch(() => {});
          await closeOpenSessionsForShutdown().catch(() => {});
          await Promise.resolve(options?.toolHooks?.onShutdown?.()).catch(() => {});
          await server.close().catch(() => {});
        } finally {
          resolveDone();
        }
      })();
    }
    return shutdownPromise;
  };

  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  process.stdin.once("end", onInputEnd);
  process.stdin.once("close", onInputEnd);
  server.onclose = () => {
    void shutdown();
  };

  try {
    await server.connect(transport);
  } catch (error) {
    cleanupListeners();
    throw error;
  }

  if (process.stdin.readableEnded || process.stdin.destroyed) {
    void shutdown();
  }

  await done;
}
