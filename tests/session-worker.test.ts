/** The MCP server's side of its session process, against a small script standing in for it. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { sessionWorker } from "../src/mcp/worker-client.ts";
import * as session from "../src/storage/session.ts";
import { tmpPath } from "./helpers.ts";

/** Answers with its pid; "die" ends it with the call unanswered, "fail" answers with an error. */
function standIn(): string {
  const dir = tmpPath();
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "worker.mjs");
  writeFileSync(
    script,
    `process.on("message", ({ id, name, shutdown }) => {
      if (shutdown) process.exit(0);
      if (name === "die") process.exit(1);
      process.send(name === "fail" ? { id, error: "no" } : { id, result: process.pid });
    });`,
  );
  return script;
}

test("calls go to one process, which ends when the server closes it", async () => {
  const worker = sessionWorker({ script: standIn() });
  const first = await worker.call("x", {});
  expect(await worker.call("x", {})).toBe(first);
  expect(first).not.toBe(process.pid);
  await expect(worker.call("fail", {})).rejects.toThrow("no");
  await worker.close();
  await expect(worker.call("x", {})).rejects.toThrow("shutting down");
});

test("a process that dies fails its calls, has its sessions cleared, and is replaced", async () => {
  const worker = sessionWorker({ script: standIn() });
  const first = await worker.call("x", { session: "gone" });
  session.save({ engine: "chrome", pid: 999_999_999, profile: "" }, "gone"); // A pid nothing has.
  await expect(worker.call("die", { session: "gone" })).rejects.toThrow("The session's browser process died (exit 1)");
  expect(session.load("gone")).toBeNull();
  expect(await worker.call("x", {})).not.toBe(first);
  await worker.close();
});
