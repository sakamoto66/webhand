/**
 * Holds one browser for a session: a command that serves CDP (browsers.json `local`), or a remote address
 * (`remote` with `url`). Started by engines/daemon-session.ts as `node ipc/daemon.ts SOCKET ENGINE LAUNCH WIDTH HEIGHT
 * STARTUP_MS`, where LAUNCH is the unexpanded definition as JSON: variables are filled in here, so no secret is on the
 * command line. It attaches one Browser and answers requests on SOCKET (see remote.ts). The socket is owner-only.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { Browser, DEFAULT_VIEWPORT } from "../browser/index.ts";
import { sleep } from "../core/format.ts";
import type { LocalDef, RemoteDef } from "../engines/config.ts";
import { type Asked, localCommand } from "../engines/local.ts";
import { remoteEndpoint } from "../engines/remote.ts";
import { type CdpRelay, startCdpRelay } from "./cdp-relay.ts";
import { failure, lines, type Method, type Reply, type Request } from "./remote.ts";

const STARTUP_MS = 15_000;

/** The command to run with its port and name, or the definition of an address that already serves CDP. */
export type Launch = ({ def: LocalDef; port: number; id: string } & Asked) | { def: RemoteDef };

interface Endpoint {
  url: string;
  headers: Record<string, string>;
}

type AttachTarget = { port: number; child: ChildProcess } | { endpoint: Endpoint; child: ChildProcess | null };

/** Attaches once the engine accepts connections. */
async function attach(
  target: AttachTarget,
  { compat, sameHost }: { compat: boolean; sameHost: boolean },
  viewport: { width: number; height: number },
  startupMs: number,
  headed: boolean,
): Promise<Browser> {
  const deadline = performance.now() + startupMs;
  for (;;) {
    try {
      const remaining = Math.ceil(deadline - performance.now());
      // about:blank gives the run its own tab; Lightpanda's placeholder tab is not one.
      const browser = await Browser.open("about:blank", {
        ...("endpoint" in target
          ? { endpoint: { ...target.endpoint, timeout: Math.min(5000, Math.max(500, remaining)) } }
          : { port: target.port }),
        rememberTab: false,
        trackWindows: true, // Some of these open no second window for target=_blank or window.open: the log should say so
        compat,
        sameHost,
      });
      if (!headed) await browser.setViewport(viewport.width, viewport.height); // A window keeps its own size.
      return browser;
    } catch (error) {
      if (target.child && target.child.exitCode !== null) throw error;
      if (performance.now() > deadline) throw error;
      await sleep("endpoint" in target ? 100 : 50);
    }
  }
}

// biome-ignore lint/suspicious/noExplicitAny: RPC parameters are untyped JSON forwarded to Browser methods.
type RpcHandler = (browser: Browser, params: any[]) => Promise<unknown> | unknown;

const HANDLERS: Record<Exclude<Method, "closeBrowser">, RpcHandler> = {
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
  allowDownloads: (b, [dir]) => {
    b.allowDownloads(dir);
    return null;
  },
  takeDownloads: (b) => b.takeDownloads(),
  openTab: async (b, [url]) => {
    await b.openTab(url ?? undefined);
    return null;
  },
  listTabs: (b) => b.listTabs(),
  closeTab: (b, [index]) => b.closeTab(index ?? undefined),
};

async function run(
  socketPath: string,
  launch: Launch,
  viewport: { width: number; height: number },
  startupMs: number,
): Promise<void> {
  const { def } = launch;
  let child: ChildProcess | null = null;
  let relay: CdpRelay | null = null;
  let endpoint: Endpoint | null = null;
  if (def.type === "local" && "port" in launch) {
    const { command, args, env, url } = localCommand(def, launch, launch);
    child = spawn(command, args, { stdio: "ignore", env });
    child.on("error", () => process.exit(1));
    child.on("exit", () => process.exit(1));
    const address = url ?? (def.dedupe_targets ? `http://127.0.0.1:${launch.port}` : null);
    if (address) endpoint = { url: address, headers: {} };
  } else {
    endpoint = remoteEndpoint(def as RemoteDef, "The remote browser");
  }
  if (endpoint && def.dedupe_targets) {
    relay = await startCdpRelay(endpoint.url);
    endpoint = { ...endpoint, url: relay.url };
  }
  const target: AttachTarget = endpoint
    ? { endpoint, child }
    : { port: (launch as { port: number }).port, child: child as ChildProcess };
  let browser: Browser;
  try {
    const headed = "headed" in launch && Boolean(launch.headed);
    // A local browser is given uploads as paths: some cannot be given a file's contents (Obscura 0.2.8).
    const how = { compat: def.compat ?? false, sameHost: def.type === "local" };
    browser = await attach(target, how, viewport, startupMs, headed);
  } catch (error) {
    await relay?.close();
    child?.removeAllListeners("exit");
    child?.kill("SIGTERM");
    throw error;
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

  /** Asks the browser to quit, so that it writes its profile out, and waits for the command to end. */
  const closeBrowser = async () => {
    stopping = true;
    child?.removeAllListeners("exit");
    const ended = new Promise<void>((resolve) => (child ? child.once("exit", () => resolve()) : resolve()));
    const cdp = await browser.browser.newBrowserCDPSession();
    await cdp.send("Browser.close").catch(() => {});
    await Promise.race([ended, sleep(5000)]);
  };

  async function handle(request: Request): Promise<Reply> {
    try {
      if (request.method === "closeBrowser") {
        await closeBrowser();
        return { id: request.id, result: null };
      }
      const handler = Object.hasOwn(HANDLERS, request.method)
        ? HANDLERS[request.method as keyof typeof HANDLERS]
        : null;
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

const [socketPath, , launchArg, widthArg, heightArg, startupMsArg] = process.argv.slice(2);
if (launchArg) {
  const width = Number.parseInt(widthArg ?? "", 10);
  const height = Number.parseInt(heightArg ?? "", 10);
  const startupMs = Number.parseInt(startupMsArg ?? "", 10);
  run(
    socketPath,
    JSON.parse(launchArg) as Launch,
    {
      width: Number.isInteger(width) ? width : DEFAULT_VIEWPORT.width,
      height: Number.isInteger(height) ? height : DEFAULT_VIEWPORT.height,
    },
    Number.isInteger(startupMs) && startupMs > 0 ? startupMs : STARTUP_MS,
  ).catch(() => process.exit(1));
}
