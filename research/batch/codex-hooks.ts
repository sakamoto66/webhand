/** Asks `codex app-server` for the hash of a hook it would run, which codex needs trusted before it runs it. */

import { spawn } from "node:child_process";
import { codexHookOverride } from "./guard.ts";

const TIMEOUT_MS = 20_000;

/** The hash `hooks/list` reports for the guard hook of a run whose guard files are in `dir`; null if it reports none. */
export function codexHookHash(dir: string): Promise<string | null> {
  return new Promise((done) => {
    const child = spawn("codex", ["app-server", "-c", codexHookOverride(dir)], {
      cwd: dir,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let buffer = "";
    let finished = false;
    const finish = (hash: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      done(hash);
    };
    const timer = setTimeout(() => finish(null), TIMEOUT_MS);
    child.on("error", () => finish(null));
    child.on("close", () => finish(null));
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const message = JSON.parse(line);
          if (message.id === 2) finish(message.result?.data?.[0]?.hooks?.[0]?.currentHash ?? null);
        } catch {
          // Not a message.
        }
      }
    });
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "webhand-batch", version: "0" } } });
    setTimeout(() => send({ method: "initialized" }), 300);
    setTimeout(() => send({ id: 2, method: "hooks/list", params: { cwds: [dir] } }), 600);
  });
}
