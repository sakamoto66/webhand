/** Real headless Chrome E2E tests for MCP-only research & WebArena runs (`research/webhand.ts`, `research/webarena-webhand.ts`). */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readSessions } from "../../research/batch/sessions.ts";
import { loadTask } from "../../research/tasks.ts";
import { createWebArenaMcpHooks } from "../../research/webarena-webhand.ts";
import { createResearchMcpHooks } from "../../research/webhand.ts";
import type { HarDocument } from "../../src/har/index.ts";
import { createMcpServer } from "../../src/mcp/server.ts";
import type { McpToolHooks } from "../../src/mcp/tools.ts";
import { closeAllPersistentSessions, enablePersistentMode } from "../../src/service/index.ts";
import { ROOT, readEvents, tmpPath } from "../helpers.ts";
import { isolate, type Move, ScriptedJev } from "../jev.ts";

const HOTEL_FILTER_MOVES: Move[] = [
  ["TYPE_TEXT", "Destination", "Destination"],
  ["CLICK", "Find stays", null],
  ["SELECT", "Design", null],
  ["CLICK", "Free cancellation", null],
  ["CLICK", "View Casa Flora", null],
  ["DONE", null, null],
];

let cleanup: () => Promise<void>;
let activeServer: Server | null = null;

async function withMcpClient(
  toolHooks: McpToolHooks,
  fn: (call: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) => Promise<void>,
): Promise<void> {
  const server = createMcpServer({ toolHooks });
  const client = new Client({ name: "research-mcp-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await fn(async (name, args) => {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError, `${name} failed: ${JSON.stringify(res)}`).not.toBe(true);
      return JSON.parse((res.content as { text: string }[])[0].text) as Record<string, unknown>;
    });
  } finally {
    await client.close();
    await server.close();
  }
}

function findRunLogs(home: string): { stamp: string; file: string; path: string }[] {
  const runsDir = join(home, "runs");
  if (!existsSync(runsDir)) return [];
  const entries: { stamp: string; file: string; path: string }[] = [];
  for (const stamp of readdirSync(runsDir).sort()) {
    const dir = join(runsDir, stamp);
    for (const file of readdirSync(dir).sort()) {
      if (file.endsWith(".jsonl")) entries.push({ stamp, file, path: join(dir, file) });
    }
  }
  return entries;
}

beforeEach(() => {
  ({ cleanup } = isolate());
  vi.stubEnv("WEBHAND_LOG", "");
  enablePersistentMode(true);
});

afterEach(async () => {
  enablePersistentMode(false);
  await closeAllPersistentSessions();
  await cleanup();
  if (activeServer) {
    const srv = activeServer;
    activeServer = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("browser_do(..., close: true) via createResearchMcpHooks preserves host goal/url, writes <task>.jsonl, and runs verify()", async () => {
  const task = await loadTask("hotel_filter");
  const home = process.env.WEBHAND_HOME as string;
  ScriptedJev.moves = [...HOTEL_FILTER_MOVES];

  await withMcpClient(createResearchMcpHooks("hotel_filter"), async (call) => {
    const result = await call("browser_do", {
      session: "temp-hotel-1",
      goal: "Custom host goal",
      url: task.startUrl(ROOT),
      values: { Destination: "Lisbon" },
      close: true,
    });
    expect(result.status).toBe("done");
    expect(result.closed).toBe(true);
    expect("verified" in result).toBe(false);
  });

  const logs = findRunLogs(home);
  expect(logs).toHaveLength(1);
  expect(logs[0].file).toBe("hotel_filter.jsonl");
  const events = readEvents(logs[0].path);
  const start = events.find((e) => e.type === "run_start");
  const end = events.find((e) => e.type === "run_end");
  expect(start?.task).toBe("hotel_filter");
  expect(start?.goal).toBe("Custom host goal");
  expect(end?.status).toBe("done");
  expect(end?.verified).toBe(true);
});

test("browser_session(close) records run_end.verified in <task>.jsonl while hiding verified from host tool response", async () => {
  const task = await loadTask("hotel_filter");
  const home = process.env.WEBHAND_HOME as string;

  await withMcpClient(createResearchMcpHooks("hotel_filter"), async (call) => {
    // Unmet goal -> verified=false in log, omitted from tool response
    ScriptedJev.moves = [["DONE", null, null]];
    const doUnmet = await call("browser_do", {
      session: "two-turn-unmet",
      goal: "Unmet attempt",
      url: task.startUrl(ROOT),
    });
    expect(doUnmet.status).toBe("done");
    const closeUnmet = await call("browser_session", {
      action: "close",
      session: "two-turn-unmet",
      status: "done",
    });
    expect(closeUnmet.status).toBe("done");
    expect("verified" in closeUnmet).toBe(false);

    // Met goal -> verified=true in log, omitted from tool response
    ScriptedJev.moves = [...HOTEL_FILTER_MOVES];
    await call("browser_do", {
      session: "two-turn-met",
      goal: "Met attempt",
      url: task.startUrl(ROOT),
      values: { Destination: "Lisbon" },
    });
    const closeMet = await call("browser_session", {
      action: "close",
      session: "two-turn-met",
      status: "done",
    });
    expect(closeMet.status).toBe("done");
    expect("verified" in closeMet).toBe(false);
  });

  const logs = findRunLogs(home);
  expect(logs.map((l) => l.file)).toEqual(["hotel_filter.jsonl", "hotel_filter.jsonl"]);
  expect(readSessions(home, "hotel_filter").map((s) => s.verified)).toEqual([false, true]);
});

test("multiple sessions in one MCP server record sequential hotel_filter.jsonl files with [false, true]", async () => {
  const task = await loadTask("hotel_filter");
  const home = process.env.WEBHAND_HOME as string;

  await withMcpClient(createResearchMcpHooks("hotel_filter"), async (call) => {
    ScriptedJev.moves = [["DONE", null, null]];
    await call("browser_do", {
      session: "s1",
      goal: "First session",
      url: task.startUrl(ROOT),
    });
    await call("browser_session", { action: "close", session: "s1", status: "done" });

    ScriptedJev.moves = [...HOTEL_FILTER_MOVES];
    const second = await call("browser_do", {
      session: "s2",
      goal: "Second session",
      url: task.startUrl(ROOT),
      values: { Destination: "Lisbon" },
      close: true,
    });
    expect(second.closed).toBe(true);
  });

  const logs = findRunLogs(home);
  expect(logs).toHaveLength(2);
  expect(logs.every((l) => l.file === "hotel_filter.jsonl")).toBe(true);
  expect(readSessions(home, "hotel_filter").map((s) => s.verified)).toEqual([false, true]);
});

test("research/webhand.ts mcp runs cleanly over stdio with WEBHAND_TASK set", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["research/webhand.ts", "mcp"],
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      WEBHAND_HOME: process.env.WEBHAND_HOME ?? "",
      WEBHAND_TASK: "hotel_filter",
      TYPESAFE_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      VITEST: "1",
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "research-stdio-client", version: "1.0.0" });
  await client.connect(transport);
  try {
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toContain("browser_do");
    const sessions = await client.callTool({ name: "browser_session", arguments: { action: "list" } });
    expect(sessions.isError).not.toBe(true);
  } finally {
    await client.close();
  }
});

test("createWebArenaMcpHooks attaches preAuthenticate, HAR recording, and webhand.jsonl while keeping host goal/url", async () => {
  const seenHeaders: Array<{ url: string; authHeader?: string; cookie?: string }> = [];
  activeServer = createServer((req, res) => {
    const url = req.url ?? "/";
    seenHeaders.push({
      url,
      authHeader: typeof req.headers["x-test-auto-login"] === "string" ? req.headers["x-test-auto-login"] : undefined,
      cookie: typeof req.headers.cookie === "string" ? req.headers.cookie : undefined,
    });
    if (url === "/") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": "wa_auth=ok; Path=/",
      });
      res.end("<h1>Pre-auth</h1>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      "<!doctype html><html><head><title>WA Task</title></head><body><p id=\"s\">Ready</p><button onclick=\"document.getElementById('s').textContent='Done'\">Finish</button></body></html>",
    );
  });
  await new Promise<void>((resolve) => activeServer?.listen(0, "127.0.0.1", resolve));
  const { port } = activeServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}/`;

  const waRoot = tmpPath();
  const outDir = join(waRoot, "out");
  mkdirSync(waRoot, { recursive: true });
  const datasetPath = join(waRoot, "dataset.json");
  const configPath = join(waRoot, "config.json");
  writeFileSync(
    datasetPath,
    JSON.stringify([
      {
        task_id: 108,
        sites: ["reddit"],
        start_urls: ["__REDDIT__/task"],
        intent: "Default dataset intent",
        intent_template_id: 1,
        eval: [],
      },
    ]),
  );
  writeFileSync(
    configPath,
    JSON.stringify({
      environments: {
        reddit: {
          urls: [baseUrl],
          use_header_login: false,
          extra: { auto_login_header: { name: "x-test-auto-login", value: "secret-user" } },
        },
      },
    }),
  );
  vi.stubEnv("WEBARENA_DATASET", datasetPath);
  vi.stubEnv("WEBARENA_CONFIG", configPath);

  ScriptedJev.moves = [
    ["CLICK", "Finish", null],
    ["DONE", null, null],
  ];

  await withMcpClient(createWebArenaMcpHooks("108", outDir), async (call) => {
    const result = await call("browser_do", {
      session: "wa-mcp-1",
      url: `${baseUrl}task`,
      goal: "Custom WA goal",
      close: true,
    });
    expect(result.status).toBe("done");
    expect(result.closed).toBe(true);
  });

  const taskDir = join(outDir, "108");
  const logPath = join(taskDir, "webhand.jsonl");
  const harFiles = readdirSync(taskDir).filter((name) => /^network.*\.har$/.test(name));
  expect(existsSync(logPath)).toBe(true);
  expect(harFiles).toHaveLength(1);
  const harPath = join(taskDir, harFiles[0]);

  const events = readEvents(logPath);
  const start = events.find((e) => e.type === "run_start");
  const end = events.find((e) => e.type === "run_end");
  expect(start?.task).toBe("webarena_108");
  expect(start?.goal).toBe("Custom WA goal");
  expect(end?.status).toBe("done");

  const har = JSON.parse(readFileSync(harPath, "utf8")) as HarDocument;
  expect(har.log.entries.some((entry) => entry.request.url.includes("/task"))).toBe(true);
  expect(JSON.stringify(har)).not.toContain("secret-user");

  const authHit = seenHeaders.find((h) => h.url === "/");
  const taskHit = seenHeaders.find((h) => h.url === "/task");
  expect(authHit?.authHeader).toBe("secret-user");
  expect(taskHit?.cookie).toContain("wa_auth=ok");
});
