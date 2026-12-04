/** Which processes research/session-reaper.ts may stop, with stand-in processes: no Chrome. */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { reapSession } from "../research/session-reaper.ts";
import { idleProcess, processAlive, processGone, tmpPath } from "./helpers.ts";

const pids: number[] = [];

async function standIn(...args: string[]): Promise<number> {
  const pid = await idleProcess(...args);
  pids.push(pid);
  return pid;
}

afterEach(() => {
  for (const pid of pids.splice(0)) if (processAlive(pid)) process.kill(pid, "SIGKILL");
});

describe("research session reaper", () => {
  test.each([
    ["a local browser", (folder: string) => ({ profile: folder }), (folder: string) => `--user-data-dir=${folder}`],
    [
      "a daemon engine",
      (folder: string) => ({ profile: folder, socket: join(folder, "rpc.sock") }),
      (folder: string) => join(folder, "rpc.sock"),
    ],
  ])("stops %s only when its command line names the session", async (_kind, stateOf, argumentOf) => {
    const folder = tmpPath();
    // Another process now has the pid; its folder name only starts like the session's.
    const other = await standIn(argumentOf(`${folder}x`));
    await reapSession({ ...stateOf(folder), pid: other });
    expect(processAlive(other)).toBe(true);
    expect(existsSync(folder)).toBe(true);

    const own = await standIn(argumentOf(folder));
    await reapSession({ ...stateOf(folder), pid: own });
    await processGone(own);
    expect(existsSync(folder)).toBe(false);
  });

  test("leaves a process that has the HAR recorder's pid but not its socket, and a saved profile's folder", async () => {
    const profile = tmpPath();
    const unrelated = await standIn("something-else");
    const browser = await standIn(`--user-data-dir=${profile}`);
    const dir = tmpPath();
    await reapSession({
      pid: browser,
      profile,
      saved_profile: "work",
      har: { pid: unrelated, socket: join(dir, "har.sock"), dir, path: join(dir, "network.har") },
    });
    await processGone(browser);
    expect(processAlive(unrelated)).toBe(true);
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(profile)).toBe(true);
  });
});
