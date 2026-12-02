/**
 * Localhost WebSocket CDP relay that deduplicates browser-level `Target.attachedToTarget` events.
 * Kitesurf Docker emits a duplicate `Target.attachedToTarget` on `Target.attachToTarget`, which causes
 * Playwright's `_CRBrowser._onAttachedToTarget` to throw `Duplicate target <id>`.
 */

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface CdpRelay {
  url: string;
  close(): Promise<void>;
}

interface CdpMessageShape {
  sessionId?: unknown;
  method?: unknown;
  params?: {
    sessionId?: unknown;
    targetId?: unknown;
    targetInfo?: { targetId?: unknown };
  };
}

/**
 * Returns true if the upstream CDP text message should be forwarded to Playwright, or false to drop
 * duplicate Target.attachedToTarget events (and their matching secondary Target.detachedFromTarget events).
 */
export function filterCdpMessage(text: string, primary: Map<string, string>): boolean {
  if (!text.includes("Target.attachedToTarget") && !text.includes("Target.detachedFromTarget")) {
    return true;
  }
  let msg: CdpMessageShape;
  try {
    msg = JSON.parse(text) as CdpMessageShape;
  } catch {
    return true;
  }
  if (msg.sessionId) return true;
  if (msg.method === "Target.attachedToTarget") {
    const tid = msg.params?.targetInfo?.targetId;
    const sid = msg.params?.sessionId;
    if (typeof tid === "string") {
      if (primary.has(tid)) return false;
      if (typeof sid === "string") primary.set(tid, sid);
    }
  } else if (msg.method === "Target.detachedFromTarget") {
    const tid = msg.params?.targetId;
    const sid = msg.params?.sessionId;
    if (typeof tid === "string" && primary.has(tid)) {
      if (primary.get(tid) === sid) primary.delete(tid);
      else return false;
    }
  }
  return true;
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

async function resolveUpstreamWsUrl(upstreamUrl: string): Promise<string> {
  if (upstreamUrl.startsWith("ws://") || upstreamUrl.startsWith("wss://")) return upstreamUrl;
  const base = upstreamUrl.replace(/\/$/, "");
  const response = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`CDP /json/version answered ${response.status}`);
  }
  const body = (await response.json()) as { webSocketDebuggerUrl?: unknown };
  if (typeof body?.webSocketDebuggerUrl !== "string") {
    throw new Error("CDP /json/version missing webSocketDebuggerUrl");
  }
  return body.webSocketDebuggerUrl;
}

/** Starts a localhost WebSocket relay bound to 127.0.0.1:0 forwarding to upstreamUrl. */
export async function startCdpRelay(upstreamUrl: string): Promise<CdpRelay> {
  const server = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  const activeSockets = new Set<Duplex>();
  const activeUpstreams = new Set<WebSocket>();

  server.on("upgrade", (req: IncomingMessage, socket: Socket) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    activeSockets.add(socket);
    const pending: string[] = [];
    const primary = new Map<string, string>();
    let upstream: WebSocket | null = null;
    let closed = false;

    const shutdown = () => {
      if (closed) return;
      closed = true;
      activeSockets.delete(socket);
      if (upstream) {
        activeUpstreams.delete(upstream);
        try {
          upstream.close();
        } catch {
          // Already closed.
        }
      }
      if (!socket.destroyed) socket.destroy();
    };

    let buf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragChunks: Buffer[] = [];

    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < off + maskLen + len) return;
        const payload = Buffer.allocUnsafe(len);
        if (masked) {
          const mask = buf.subarray(off, off + 4);
          const data = buf.subarray(off + 4, off + 4 + len);
          for (let i = 0; i < len; i++) payload[i] = data[i] ^ mask[i & 3];
        } else {
          buf.copy(payload, 0, off, off + len);
        }
        buf = buf.subarray(off + maskLen + len);
        if (opcode === 0x8) {
          shutdown();
          return;
        }
        if (opcode === 0x9) {
          if (!socket.destroyed) socket.write(encodeWsFrame(0xa, payload));
          continue;
        }
        if (opcode === 0xa) continue;
        if (opcode !== 0) {
          fragOpcode = opcode;
          fragChunks = [payload];
        } else {
          fragChunks.push(payload);
        }
        if (fin && fragOpcode === 0x1) {
          const text = Buffer.concat(fragChunks).toString("utf8");
          fragChunks = [];
          if (upstream?.readyState === WebSocket.OPEN) upstream.send(text);
          else pending.push(text);
        }
      }
    });
    socket.on("close", shutdown);
    socket.on("error", shutdown);

    void resolveUpstreamWsUrl(upstreamUrl)
      .then((wsUrl) => {
        if (closed) return;
        const ws = new WebSocket(wsUrl);
        upstream = ws;
        activeUpstreams.add(ws);
        ws.onopen = () => {
          for (const msg of pending.splice(0)) ws.send(msg);
        };
        ws.onmessage = (event) => {
          const text =
            typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("utf8");
          if (!filterCdpMessage(text, primary)) return;
          if (!socket.destroyed) socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
        };
        ws.onclose = shutdown;
        ws.onerror = shutdown;
      })
      .catch(shutdown);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}/devtools/browser`,
    async close() {
      for (const ws of activeUpstreams) {
        try {
          ws.close();
        } catch {
          // Already closed.
        }
      }
      for (const sock of activeSockets) sock.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
