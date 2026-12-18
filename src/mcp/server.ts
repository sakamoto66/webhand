/**
 * wiz-browser MCP stdio server (`wiz-browser mcp`).
 * Keeps browser sessions alive in-process across tool calls and cleans up throwaway browsers on exit.
 */

import { readFileSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { sleep } from "../core/format.ts";
import {
  abortInteractiveOps,
  closeOpenSessionsForShutdown,
  enablePersistentMode,
  stopAllActiveRecordings,
} from "../service/index.ts";
import { compactJson } from "./format.ts";
import { getMcpPrompt, MCP_PROMPTS } from "./prompts.ts";
import { dispatchMcpTool, isCloseToolCall, MCP_TOOLS, type McpToolHooks, SERVER_INSTRUCTIONS } from "./tools.ts";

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

const inFlightClosesFor = new WeakMap<Set<Promise<unknown>>, Set<Promise<unknown>>>();

export function createMcpServer(options?: {
  toolHooks?: McpToolHooks;
  inFlight?: Set<Promise<unknown>>;
  isShuttingDown?: () => boolean;
  isAbortingShutdown?: () => boolean;
  /** Tools removed from the advertised list and rejected when called (research runs only). */
  disabledTools?: ReadonlySet<string>;
  instructions?: string;
}): Server {
  const server = new Server(
    { name: "wiz-browser", version: packageVersion() },
    {
      capabilities: { tools: {}, prompts: {} },
      instructions: options?.instructions ?? SERVER_INSTRUCTIONS,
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
    tools: options?.disabledTools?.size
      ? MCP_TOOLS.filter((tool) => !options.disabledTools?.has(tool.name))
      : MCP_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (options?.isShuttingDown?.()) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "MCP server is shutting down" }) }],
      };
    }
    const { name, arguments: rawArgs } = request.params;
    if (options?.disabledTools?.has(name)) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: `Tool ${name} is not available in this run` }) }],
      };
    }
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const closeSet = options?.inFlight ? inFlightClosesFor.get(options.inFlight) : undefined;
    let isClose = isCloseToolCall(name, args);
    let run!: Promise<{ isError?: boolean; content: Array<{ type: string; text: string }> }>;
    run = (async () => {
      try {
        const result = await dispatchMcpTool(name, args, options?.toolHooks, {
          isAbortingShutdown: options?.isAbortingShutdown,
          onPrepared: (preparedArgs) => {
            isClose = isCloseToolCall(name, preparedArgs);
            if (isClose) closeSet?.add(run);
            else closeSet?.delete(run);
          },
        });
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
    })();
    options?.inFlight?.add(run);
    if (isClose) closeSet?.add(run);
    try {
      return await run;
    } finally {
      options?.inFlight?.delete(run);
      closeSet?.delete(run);
    }
  });

  return server;
}

export async function runMcpStdioServer(options?: {
  toolHooks?: McpToolHooks;
  stdin?: Readable;
  stdout?: Writable;
  disabledTools?: ReadonlySet<string>;
  instructions?: string;
}): Promise<void> {
  enablePersistentMode(true);
  const stdin = options?.stdin ?? process.stdin;
  const stdout = options?.stdout ?? process.stdout;
  const inFlight = new Set<Promise<unknown>>();
  const inFlightCloses = new Set<Promise<unknown>>();
  inFlightClosesFor.set(inFlight, inFlightCloses);
  let shuttingDown = false;
  let abortingShutdown = false;
  const server = createMcpServer({
    toolHooks: options?.toolHooks,
    inFlight,
    isShuttingDown: () => shuttingDown,
    isAbortingShutdown: () => abortingShutdown,
    disabledTools: options?.disabledTools,
    instructions: options?.instructions,
  });
  const transport = new StdioServerTransport(stdin, stdout);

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

  const cleanupInputListeners = () => {
    stdin.off("end", onInputEnd);
    stdin.off("close", onInputEnd);
  };

  const cleanupSignalListeners = () => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  };

  const shutdown = (): Promise<void> => {
    if (!shutdownPromise) {
      shuttingDown = true;
      cleanupInputListeners();
      // Keep SIGINT/SIGTERM handlers armed until shutdown completes so a client SIGTERM
      // sent shortly after stdin closes does not kill the fallback close mid-flight.
      shutdownPromise = (async () => {
        try {
          if (inFlight.size > 0) {
            await Promise.race([Promise.allSettled([...inFlight]), sleep(500)]);
          }
          abortingShutdown = true;
          abortInteractiveOps();
          const [, fallbackReport] = await Promise.all([
            stopAllActiveRecordings().catch(() => false),
            closeOpenSessionsForShutdown(options?.toolHooks?.onCloseFallback).catch(() => ({
              waitedForInProgressClose: false,
              abortedInFlight: false,
            })),
          ]);
          if (inFlight.size > 0) {
            const waitMs = fallbackReport.waitedForInProgressClose || inFlightCloses.size > 0 ? 2000 : 500;
            await Promise.race([Promise.allSettled([...inFlight]), sleep(waitMs)]);
          }
          await Promise.resolve(options?.toolHooks?.onShutdown?.()).catch(() => {});
          await server.close().catch(() => {});
        } finally {
          cleanupSignalListeners();
          resolveDone();
        }
      })();
    }
    return shutdownPromise;
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  stdin.once("end", onInputEnd);
  stdin.once("close", onInputEnd);
  server.onclose = () => {
    void shutdown();
  };

  try {
    await server.connect(transport);
  } catch (error) {
    cleanupInputListeners();
    cleanupSignalListeners();
    throw error;
  }

  if (stdin.readableEnded || stdin.destroyed) {
    void shutdown();
  }

  await done;
}
