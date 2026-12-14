/**
 * Holds one browser for a session, for engines that lose their pages when a CDP connection ends (Lightpanda, Obscura,
 * Docker CDP engines). Started by session.startChrome as either:
 * - `node ipc/daemon.ts SOCKET ENGINE BINARY PORT WIDTH HEIGHT` (served engine)
 * - `node ipc/daemon.ts SOCKET ENGINE --endpoint CDP_URL WIDTH HEIGHT STARTUP_MS` (external/container CDP endpoint)
 * It attaches one Browser to it and answers the CLI's requests on SOCKET (see remote.ts). The socket is owner-only.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { Browser, DEFAULT_VIEWPORT } from "../browser/index.ts";
import { sleep } from "../core/format.ts";
import { engineFor } from "../engines/index.ts";
import type { Engine } from "../engines/types.ts";
import { type CdpRelay, startCdpRelay } from "./cdp-relay.ts";
import { failure, lines, type Method, type Reply, type Request } from "./remote.ts";

const STARTUP_MS = 15_000;
type Serve = NonNullable<Engine["serve"]>;

type AttachTarget = { port: number; child: ChildProcess } | { endpointUrl: string };
/** What the command line names: a binary to serve CDP on a port, or an endpoint that already serves it. */
type Launch = { executable: string; port: number } | { endpointUrl: string };

/** Attaches once the engine accepts connections. */
async function attach(
  target: AttachTarget,
  compat: boolean,
  viewport: { width: number; height: number },
  startupMs: number,
): Promise<Browser> {
  const deadline = performance.now() + startupMs;
  for (;;) {
    try {
      const remaining = Math.ceil(deadline - performance.now());
      // about:blank gives the run its own tab; Lightpanda's placeholder tab is not one.
      const browser = await Browser.open("about:blank", {
        ...("endpointUrl" in target
          ? { endpoint: { url: target.endpointUrl, headers: {}, timeout: Math.min(5000, Math.max(500, remaining)) } }
          : { port: target.port }),
        rememberTab: false,
        trackWindows: true, // Neither engine opens a second window for target=_blank or window.open: the log should say so
        compat,
      });
      await browser.setViewport(viewport.width, viewport.height);
      return browser;
    } catch (error) {
      if ("child" in target && target.child.exitCode !== null) throw error;
      if (performance.now() > deadline) throw error;
      await sleep("endpointUrl" in target ? 100 : 50);
    }
  }
}

// biome-ignore lint/suspicious/noExplicitAny: RPC parameters are untyped JSON forwarded to Browser methods.
type RpcHandler = (browser: Browser, params: any[]) => Promise<unknown> | unknown;

const HANDLERS: Record<Method, RpcHandler> = {
  version: (b) => b.version,
  observe: (b) => b.observe(),
  fresh: (b, [page, action]) => b.fresh(page, action),
  act: async (b, [action, page, text]) => {
    await b.act(action, page, text);
    return null;
  },
  contexts: (b, [nodes]) => b.contexts(nodes),
  goto: async (b, [url]) => {
    await b.goto(url);
    return null;
  },
  rows: (b) => b.rows(),
  listEnd: (b) => b.listEnd(),
  textLines: (b) => b.textLines(),
  check: (b) => b.check(),
  unseen: (b) => b.unseen(),
  sentRequest: (b) => b.sentRequest(),
  ignoredWindows: (b) => b.ignoredWindows(),
  screenshot: async (b) => (await b.screenshot()).toString("base64"),
  screenshotJpeg: (b, [quality]) => b.screenshotJpeg(quality),
  inspectPoint: (b, [x, y]) => b.inspectPoint(x, y),
  evaluate: (b, [expression, options]) => b.evaluate(expression, options),
  frameUrls: (b) => b.frames().map((f) => f.url()),
  evaluateFrame: (b, [index, expression]) => b.frames()[index]?.evaluate(expression) ?? null,
  storageState: (b) => b.storageState(),
  restore: (b, [state, url]) => b.restore(state, url),
  guardDocuments: async (b, [allow]) => {
    await b.guardDocuments(allow);
    return null;
  },
};

async function run(
  socketPath: string,
  engine: string,
  launch: Launch,
  viewport: { width: number; height: number },
  startupMs: number,
): Promise<void> {
  const engineDef = engineFor(engine);
  const compat = engineDef.serve?.compat ?? false;
  let child: ChildProcess | null = null;
  let relay: CdpRelay | null = null;
  let browser: Browser;
  if ("endpointUrl" in launch) {
    let { endpointUrl } = launch;
    if (engineDef.dedupeTargets) {
      relay = await startCdpRelay(endpointUrl);
      endpointUrl = relay.url;
    }
    try {
      browser = await attach({ endpointUrl }, compat, viewport, startupMs);
    } catch (error) {
      await relay?.close();
      throw error;
    }
  } else {
    const serve = engineDef.serve as Serve;
    const { executable, port } = launch;
    child = spawn(executable, serve.arguments(port), { stdio: "ignore" });
    child.on("exit", () => process.exit(1));
    browser = await attach({ port, child }, compat, viewport, startupMs);
  }
  const server = createServer();
  let stopping = false;

  const stop = async () => {
    stopping = true;
    server.close();
    await browser.close();
    await relay?.close();
    if (child) child.kill("SIGTERM");
    rmSync(socketPath, { force: true });
    process.exit(0);
  };
  browser.browser.on("disconnected", () => {
    if (!stopping) process.exit(1);
  });
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  async function handle(request: Request): Promise<Reply> {
    try {
      const handler = Object.hasOwn(HANDLERS, request.method) ? HANDLERS[request.method as Method] : null;
      if (!handler) throw new Error(`Unknown method ${request.method}`);
      browser.view = request.view;
      return { id: request.id, result: await handler(browser, request.params) };
    } catch (error) {
      return { id: request.id, error: failure(error) };
    }
  }

  // One request at a time: a command is one thing happening to the page.
  let queue: Promise<unknown> = Promise.resolve();
  server.on("connection", (socket: Socket) => {
    socket.on("error", () => {});
    socket.on(
      "data",
      lines((line) => {
        const request = JSON.parse(line) as Request;
        queue = queue.then(async () => {
          const reply = await handle(request);
          if (!socket.destroyed) socket.write(`${JSON.stringify(reply)}\n`);
        });
      }),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      chmodSync(socketPath, 0o600);
      resolve();
    });
  });
}

const [socketPath, engine, executableOrFlag, portOrUrl, widthArg, heightArg, startupMsArg] = process.argv.slice(2);
const width = widthArg ? Number.parseInt(widthArg, 10) : DEFAULT_VIEWPORT.width;
const height = heightArg ? Number.parseInt(heightArg, 10) : DEFAULT_VIEWPORT.height;
const parsedStartup = startupMsArg ? Number.parseInt(startupMsArg, 10) : STARTUP_MS;
const startupMs = Number.isInteger(parsedStartup) && parsedStartup > 0 ? parsedStartup : STARTUP_MS;
run(
  socketPath,
  engine,
  executableOrFlag === "--endpoint"
    ? { endpointUrl: portOrUrl }
    : { executable: executableOrFlag, port: Number.parseInt(portOrUrl, 10) },
  {
    width: Number.isInteger(width) ? width : DEFAULT_VIEWPORT.width,
    height: Number.isInteger(height) ? height : DEFAULT_VIEWPORT.height,
  },
  startupMs,
).catch(() => process.exit(1));
