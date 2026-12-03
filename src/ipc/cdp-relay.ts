/**
 * Localhost WebSocket CDP relay that deduplicates browser-level `Target.attachedToTarget` events.
 * Kitesurf Docker emits a duplicate `Target.attachedToTarget` on `Target.attachToTarget`, which causes
 * Playwright's `_CRBrowser._onAttachedToTarget` to throw `Duplicate target <id>`.
 */

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";
import { decodeWsFrame, encodeWsFrame, OPCODE } from "./ws-frame.ts";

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

function acceptUpgrade(socket: Socket, key: string): void {
  const accept = createHash("sha1")
    .update(key + WS_GUID)
    .digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
}

/** Reads the client's frames: answers pings, calls onClose on a close frame, and joins fragments into text messages. */
function clientReader(socket: Socket, onText: (text: string) => void, onClose: () => void): (chunk: Buffer) => void {
  let buf = Buffer.alloc(0);
  let fragOpcode = 0;
  let fragChunks: Buffer[] = [];

  const onData = (opcode: number, fin: boolean, payload: Buffer): void => {
    if (opcode !== OPCODE.continuation) {
      fragOpcode = opcode;
      fragChunks = [payload];
    } else {
      fragChunks.push(payload);
    }
    if (fin && fragOpcode === OPCODE.text) {
      const text = Buffer.concat(fragChunks).toString("utf8");
      fragChunks = [];
      onText(text);
    }
  };

  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (let frame = decodeWsFrame(buf); frame; frame = decodeWsFrame(buf)) {
      const { fin, opcode, payload } = frame;
      buf = buf.subarray(frame.size);
      if (opcode === OPCODE.close) {
        onClose();
        return;
      }
      if (opcode === OPCODE.ping) {
        if (!socket.destroyed) socket.write(encodeWsFrame(OPCODE.pong, payload));
        continue;
      }
      if (opcode !== OPCODE.pong) onData(opcode, fin, payload);
    }
  };
}

/** Connects one upgraded client socket to its own upstream WebSocket until either side closes. */
function bridgeClient(
  socket: Socket,
  upstreamUrl: string,
  activeSockets: Set<Duplex>,
  activeUpstreams: Set<WebSocket>,
): void {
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
      closeQuietly(upstream);
    }
    if (!socket.destroyed) socket.destroy();
  };

  const toUpstream = (text: string) => {
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(text);
    else pending.push(text);
  };

  const toClient = (event: MessageEvent) => {
    const text = typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("utf8");
    if (!filterCdpMessage(text, primary)) return;
    if (!socket.destroyed) socket.write(encodeWsFrame(OPCODE.text, Buffer.from(text, "utf8")));
  };

  socket.on("data", clientReader(socket, toUpstream, shutdown));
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
      ws.onmessage = toClient;
      ws.onclose = shutdown;
      ws.onerror = shutdown;
    })
    .catch(shutdown);
}

function closeQuietly(ws: WebSocket): void {
  try {
    ws.close();
  } catch {
    // Already closed.
  }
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
    acceptUpgrade(socket, key);
    bridgeClient(socket, upstreamUrl, activeSockets, activeUpstreams);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}/devtools/browser`,
    async close() {
      for (const ws of activeUpstreams) closeQuietly(ws);
      for (const sock of activeSockets) sock.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
