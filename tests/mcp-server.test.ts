/** Unit tests for the webhand MCP server (7 tools, schemas, compact formatting, JSON-RPC round-trip). */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "vitest";
import { compactJson } from "../src/mcp/format.ts";
import { createMcpServer } from "../src/mcp/server.ts";
import { MCP_TOOLS, SERVER_INSTRUCTIONS } from "../src/mcp/tools.ts";

test("MCP server exposes exactly 7 compact browser_* tools and concise instructions", async () => {
  const server = createMcpServer();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual([
      "browser_do",
      "browser_read",
      "browser_act",
      "browser_verify",
      "browser_inspect",
      "browser_playbook",
      "browser_session",
    ]);
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(1500);
    expect(JSON.stringify(MCP_TOOLS).length).toBeLessThan(10000);

    // Call browser_playbook(save -> list -> approve) over live MCP JSON-RPC
    const saved = await client.callTool({
      name: "browser_playbook",
      arguments: {
        action: "save",
        id: "mcp/demo",
        scope: "user",
        title: "MCP Demo",
        start_url: "https://demo.test/",
        steps: ["Click Start"],
      },
    });
    expect(saved.isError).not.toBe(true);
    const savedPayload = JSON.parse((saved.content as { text: string }[])[0].text);
    expect(savedPayload.playbook.status).toBe("draft");

    const approved = await client.callTool({
      name: "browser_playbook",
      arguments: { action: "approve", id: "mcp/demo" },
    });
    expect(JSON.parse((approved.content as { text: string }[])[0].text).playbook.status).toBe("approved");

    const listedPb = await client.callTool({
      name: "browser_playbook",
      arguments: { action: "list" },
    });
    const listPayload = JSON.parse((listedPb.content as { text: string }[])[0].text);
    expect(listPayload.playbooks.some((p: { id: string }) => p.id === "mcp/demo")).toBe(true);

    // Call browser_session(list) & error path
    const sessions = await client.callTool({
      name: "browser_session",
      arguments: { action: "list" },
    });
    expect(sessions.isError).not.toBe(true);

    const err = await client.callTool({
      name: "browser_playbook",
      arguments: { action: "get", id: "nonexistent/id" },
    });
    expect(err.isError).toBe(true);
    expect((err.content as { text: string }[])[0].text).toContain("Playbook not found");

    // Verify on-demand MCP prompt `teach_playbook`
    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toContain("teach_playbook");
    const teachPrompt = await client.getPrompt({
      name: "teach_playbook",
      arguments: { source: "record", id: "demo/flow" },
    });
    expect(teachPrompt.messages[0]?.content).toMatchObject({
      type: "text",
      text: expect.stringContaining("record_start"),
    });

    // Exercise dispatch error paths for remaining MCP tools (no active session / unknown tool)
    for (const [name, args] of [
      ["browser_do", { goal: "Missing url" }],
      ["browser_read", { mode: "summary" }],
      ["browser_act", { action: "wait" }],
      ["browser_verify", { checks: ["text:OK"] }],
      ["browser_inspect", { what: "tabs" }],
      ["unknown_tool", {}],
    ] as const) {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError, name).toBe(true);
    }

    // Exercise session profile_list / auth_list / close already_closed
    for (const action of ["profile_list", "auth_list", "close"] as const) {
      const res = await client.callTool({ name: "browser_session", arguments: { action } });
      expect(res.isError, action).not.toBe(true);
    }
  } finally {
    await client.close();
    await server.close();
  }
});

test("compactJson strips null, empty strings, empty arrays, and internal exit_code", () => {
  const out = JSON.parse(
    compactJson({
      status: "done",
      exit_code: 0,
      emptyStr: "",
      emptyArr: [],
      nil: null,
      nested: { keep: 1, drop: undefined },
    }),
  );
  expect(out).toEqual({ status: "done", nested: { keep: 1 } });
});

test("webhand mcp stays alive over stdio and handles initialize, listTools, and callTool", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["src/bin.ts", "mcp"],
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      WEBHAND_HOME: process.env.WEBHAND_HOME ?? "",
      TYPESAFE_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      VITEST: "1",
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "stdio-test-client", version: "1.0.0" });

  await client.connect(transport);
  try {
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual([
      "browser_do",
      "browser_read",
      "browser_act",
      "browser_verify",
      "browser_inspect",
      "browser_playbook",
      "browser_session",
    ]);

    const sessions = await client.callTool({
      name: "browser_session",
      arguments: { action: "list" },
    });
    expect(sessions.isError).not.toBe(true);
  } finally {
    await client.close();
  }
});
