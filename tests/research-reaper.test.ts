/** Which processes research/session-reaper.ts may stop, with stand-in processes: no Chrome. */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { reapSession, spawnWatcher } from "../research/session-reaper.ts";
import { fileFor, use as useSession } from "../src/storage/session-paths.ts";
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

  test("stops a local browser only when its command names the port the session gave it", async () => {
    const stateOf = (pid: number) => ({
      pid,
      profile: "",
      saved_profile: null,
      engine: "mine",
      browser: { type: "local", command: "x" },
      instance: { port: 4567, id: "a" },
    });
    const other = await standIn("--port=45678");
    await reapSession(stateOf(other));
    expect(processAlive(other)).toBe(true);

    const own = await standIn("--port=4567");
    await reapSession(stateOf(own));
    await processGone(own);
  });

  test("asks the HAR recorder to flush with SIGTERM before stopping the browser", async () => {
    const profile = tmpPath();
    const dir = tmpPath();
    const marker = join(dir, "flushed.txt");
    const ready = join(dir, "ready.txt");
    const script = join(dir, "recorder.mjs");
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";\nprocess.on("SIGTERM", () => { writeFileSync(process.argv[3], "flushed"); process.exit(0); });\nwriteFileSync(process.argv[4], "ready");\nsetInterval(() => {}, 1000);\n`,
    );
    const socket = join(dir, "sock", "har.sock");
    const recorder = spawn(process.execPath, [script, socket, marker, ready], { detached: true, stdio: "ignore" });
    pids.push(recorder.pid as number);
    await new Promise((done) => recorder.once("spawn", done));
    recorder.unref();
    await vi.waitFor(
      () => {
        if (!existsSync(ready)) throw new Error("recorder not ready");
      },
      { timeout: 10_000 },
    );
    const browser = await standIn(`--user-data-dir=${profile}`);

    await reapSession({
      pid: browser,
      profile,
      har: { pid: recorder.pid as number, socket, dir, path: join(dir, "network.har") },
    });

    await processGone(recorder.pid as number);
    expect(existsSync(marker)).toBe(true);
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

  test("falls back to SIGKILL when a HAR recorder ignores SIGTERM", async () => {
    const profile = tmpPath();
    const dir = tmpPath();
    const ready = join(dir, "ready.txt");
    const script = join(dir, "stubborn-recorder.mjs");
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";\nprocess.on("SIGTERM", () => {});\nwriteFileSync(process.argv[3], "ready");\nsetInterval(() => {}, 1000);\n`,
    );
    const socket = join(dir, "sock", "har.sock");
    const recorder = spawn(process.execPath, [script, socket, ready], { detached: true, stdio: "ignore" });
    pids.push(recorder.pid as number);
    await new Promise((done) => recorder.once("spawn", done));
    recorder.unref();
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 10_000 });
    const browser = await standIn(`--user-data-dir=${profile}`);

    await reapSession(
      {
        pid: browser,
        profile,
        har: { pid: recorder.pid as number, socket, dir, path: join(dir, "network.har") },
      },
      { flushGraceMs: 100 },
    );

    await processGone(recorder.pid as number);
    await processGone(browser);
  });

  test("spawnWatcher watches explicit sid session file even when global session.use() differs", async () => {
    const profile = tmpPath();
    const browser = await standIn(`--user-data-dir=${profile}`);
    useSession("target-sid");
    const launched = { pid: browser, profile };
    // Write session-target-sid.json and switch global currentId before spawnWatcher runs.
    const targetFile = fileFor("target-sid", "session", ".json");
    mkdirSync(dirname(targetFile), { recursive: true });
    writeFileSync(targetFile, JSON.stringify(launched));
    useSession("other-sid");
    vi.stubEnv("WIZ_BROWSER_RESEARCH_SESSION_IDLE_MS", "200");
    spawnWatcher(launched, "target-sid");
    await processGone(browser);
    expect(readFileSync(targetFile, "utf8")).toBeTruthy();
  });
});
