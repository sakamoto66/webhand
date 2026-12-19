/** `wiz-browser mcp` as shipped: the sessions live in its child process. No call here reaches Jev. */

import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "vitest";
import { processGone, ROOT, tmpPath } from "../helpers.ts";

const childrenOf = (pid: number): number[] => {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map(Number);
  } catch {
    return [];
  }
};

test("a session is held by a child of the server, which survives that child being killed", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end("<title>held</title><button>Go</button>");
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  // The child of a vitest run would refuse to make a Jev client at all. None of these calls reaches Jev.
  const { VITEST: _vitest, ...env } = process.env as Record<string, string>;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(ROOT, "src/bin.ts"), "mcp"],
    cwd: tmpPath(),
    env: { ...env, WIZ_BROWSER_HOME: tmpPath(), TYPESAFE_API_KEY: "test-only" },
  });
  const client = new Client({ name: "mcp-worker-test", version: "1.0.0" });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { error: Boolean(result.isError), text: (result.content as { text: string }[])[0].text };
  };
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const opened = await call("browser_do", { goal: "g", url });
    expect(opened.text).toContain("needs_plan");
    expect((await call("browser_read", { mode: "elements" })).text).toContain("Go");

    const [worker] = childrenOf(transport.pid as number);
    const browsers = childrenOf(worker);
    expect(browsers.length).toBeGreaterThan(0);
    process.kill(worker, "SIGKILL");
    await processGone(browsers[0]); // The server stops what the dead process could not.

    const after = await call("browser_read", { mode: "elements" });
    expect(after).toMatchObject({ error: true });
    expect(after.text).toContain("No active session");
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  } finally {
    await client.close();
    server.close();
  }
}, 90_000);
