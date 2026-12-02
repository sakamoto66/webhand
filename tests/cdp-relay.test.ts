/** Unit tests for the localhost CDP relay that deduplicates Target.attachedToTarget events. */

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "vitest";
import { filterCdpMessage, startCdpRelay } from "../src/ipc/cdp-relay.ts";

function frameText(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}

test("filterCdpMessage drops duplicate Target.attachedToTarget and secondary Target.detachedFromTarget", () => {
  const primary = new Map<string, string>();

  // First attach for target t1 -> forward and record s1
  expect(
    filterCdpMessage(
      JSON.stringify({
        method: "Target.attachedToTarget",
        params: { sessionId: "s1", targetInfo: { targetId: "t1", type: "page" } },
      }),
      primary,
    ),
  ).toBe(true);

  // Duplicate attach for target t1 with s2 -> drop
  expect(
    filterCdpMessage(
      JSON.stringify({
        method: "Target.attachedToTarget",
        params: { sessionId: "s2", targetInfo: { targetId: "t1", type: "page" } },
      }),
      primary,
    ),
  ).toBe(false);

  // RPC response for Target.attachToTarget -> forward
  expect(filterCdpMessage(JSON.stringify({ id: 2, result: { sessionId: "s2" } }), primary)).toBe(true);

  // Session-scoped message -> forward
  expect(
    filterCdpMessage(
      JSON.stringify({
        sessionId: "s1",
        method: "Target.attachedToTarget",
        params: { sessionId: "s3", targetInfo: { targetId: "t1" } },
      }),
      primary,
    ),
  ).toBe(true);

  // Detach of secondary session s2 -> drop (target t1 still active under s1)
  expect(
    filterCdpMessage(
      JSON.stringify({
        method: "Target.detachedFromTarget",
        params: { sessionId: "s2", targetId: "t1" },
      }),
      primary,
    ),
  ).toBe(false);

  // Detach of primary session s1 -> forward and clear
  expect(
    filterCdpMessage(
      JSON.stringify({
        method: "Target.detachedFromTarget",
        params: { sessionId: "s1", targetId: "t1" },
      }),
      primary,
    ),
  ).toBe(true);

  // Subsequent attach after primary detached -> forward
  expect(
    filterCdpMessage(
      JSON.stringify({
        method: "Target.attachedToTarget",
        params: { sessionId: "s4", targetInfo: { targetId: "t1", type: "page" } },
      }),
      primary,
    ),
  ).toBe(true);
});

test("startCdpRelay forwards messages and strips duplicate Target.attachedToTarget end-to-end", async () => {
  const upstreamServer = createServer();
  const sockets = new Set<import("node:net").Socket>();
  upstreamServer.on("upgrade", (req, socket) => {
    sockets.add(socket as import("node:net").Socket);
    socket.on("close", () => sockets.delete(socket as import("node:net").Socket));
    const key = req.headers["sec-websocket-key"] as string;
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.once("data", () => {
      socket.write(
        frameText(
          JSON.stringify({
            method: "Target.attachedToTarget",
            params: { sessionId: "s1", targetInfo: { targetId: "t1", type: "page" } },
          }),
        ),
      );
      socket.write(
        frameText(
          JSON.stringify({
            method: "Target.attachedToTarget",
            params: { sessionId: "s2", targetInfo: { targetId: "t1", type: "page" } },
          }),
        ),
      );
      socket.write(frameText(JSON.stringify({ id: 1, result: { sessionId: "s2" } })));
    });
  });
  await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", resolve));
  const { port } = upstreamServer.address() as AddressInfo;

  const relay = await startCdpRelay(`ws://127.0.0.1:${port}/devtools/browser`);
  try {
    const received: unknown[] = [];
    const client = new WebSocket(relay.url);
    await new Promise<void>((resolve, reject) => {
      client.onopen = () => {
        client.send(JSON.stringify({ id: 1, method: "Target.attachToTarget" }));
      };
      client.onmessage = (ev) => {
        const parsed = JSON.parse(String(ev.data)) as { id?: number };
        received.push(parsed);
        if (parsed.id === 1) resolve();
      };
      client.onerror = () => reject(new Error("WebSocket error"));
    });
    client.close();
    expect(received).toEqual([
      {
        method: "Target.attachedToTarget",
        params: { sessionId: "s1", targetInfo: { targetId: "t1", type: "page" } },
      },
      { id: 1, result: { sessionId: "s2" } },
    ]);
  } finally {
    await relay.close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  }
});
