/** research/batch/registry.ts: the queue that all batches of a machine share. Each test has its own database. */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { MAX_RUNNING, type PlannedRun, type Registration, register, registryFile } from "../research/batch/registry.ts";
import { tmpPath } from "./helpers.ts";

const info = (out: string, parallel = 3) => ({ out, cwd: "/repo", agent: "claude", model: "m", commit: "c", parallel });
const runs = (count: number, serial = false, kind = "research"): PlannedRun[] =>
  Array.from({ length: count }, (_, i) => ({ task: `t${i}`, n: 1, kind, serial }));
const start = (batch: Registration, seq: number) => batch.tryStart(seq, () => {});
const rows = (file: string, sql: string) => {
  const db = new DatabaseSync(file);
  try {
    return db
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};
const file = () => join(tmpPath(), "sub", "batches.db");

describe("the batch registry", () => {
  it("keeps all batches together at three runs, the earlier batch first", () => {
    const db = file();
    const a = register(db, info("/a"), runs(5));
    const b = register(db, info("/b"), runs(2));
    // a could start three, so b gets none of them even when it asks first.
    expect(start(b, 0)).toBe(false);
    expect([0, 1, 2].map((seq) => start(a, seq))).toEqual([true, true, true]);
    expect(MAX_RUNNING).toBe(3);
    expect(start(b, 0)).toBe(false);
    a.finish(0);
    // a still has two waiting: the freed slot is its.
    expect(start(b, 0)).toBe(false);
    expect(start(a, 3)).toBe(true);
    a.finish(1);
    expect(start(a, 4)).toBe(true);
    a.finish(2);
    expect(start(b, 0)).toBe(true);
  });

  it("starts a run only once", () => {
    const a = register(file(), info("/a"), runs(2));
    expect(start(a, 0)).toBe(true);
    expect(start(a, 0)).toBe(false);
  });

  it("leaves a later batch the slots an earlier one cannot use under its own limit", () => {
    const db = file();
    const a = register(db, info("/a", 1), runs(3));
    const b = register(db, info("/b"), runs(3));
    // a's next run has its slot kept, so b has two.
    expect([0, 1, 2].map((seq) => start(b, seq))).toEqual([true, true, false]);
    expect([0, 1].map((seq) => start(a, seq))).toEqual([true, false]);
    b.finish(0);
    expect(start(b, 2)).toBe(true);
  });

  it("runs a serial run alone, and lets no later batch pass it while it is next", () => {
    const db = file();
    const a = register(db, info("/a"), [...runs(1), { task: "s", n: 1, kind: "research", serial: true }]);
    const b = register(db, info("/b"), runs(3));
    expect(start(a, 0)).toBe(true);
    expect(start(a, 1)).toBe(false);
    expect(start(b, 0)).toBe(false);
    a.finish(0);
    expect(start(b, 0)).toBe(false);
    expect(start(a, 1)).toBe(true);
    expect(start(b, 0)).toBe(false);
    a.finish(1);
    expect(start(b, 0)).toBe(true);
  });

  it("makes a later batch's serial run wait for every earlier run", () => {
    const db = file();
    const a = register(db, info("/a"), runs(1));
    const b = register(db, info("/b"), runs(1, true));
    expect(start(b, 0)).toBe(false);
    expect(start(a, 0)).toBe(true);
    expect(start(b, 0)).toBe(false);
    a.end("finished");
    expect(start(b, 0)).toBe(true);
  });

  it("tells how many runs of the same kind are under way, and starts nothing when the preparation fails", () => {
    const db = file();
    const a = register(db, info("/a"), runs(1, false, "webarena"));
    const b = register(db, info("/b"), runs(1, false, "webarena"));
    const seen: number[] = [];
    a.tryStart(0, (n) => seen.push(n));
    expect(() =>
      b.tryStart(0, () => {
        throw new Error("no");
      }),
    ).toThrow("no");
    b.tryStart(0, (n) => seen.push(n));
    expect(seen).toEqual([0, 1]);
  });

  it("drops what a batch will not run, and records how it ended", () => {
    const db = file();
    const a = register(db, info("/a"), runs(3));
    const b = register(db, info("/b"), runs(3));
    start(a, 0);
    a.giveUp();
    expect([0, 1].map((seq) => start(b, seq))).toEqual([true, true]);
    a.end("stopped");
    a.end("finished");
    expect(rows(db, "SELECT end_reason FROM batches WHERE id = 1")).toEqual([{ end_reason: "stopped" }]);
    expect(rows(db, "SELECT state FROM runs WHERE batch = 1 ORDER BY seq").map((row) => row.state)).toEqual([
      "interrupted",
      "dropped",
      "dropped",
    ]);
  });

  it("refuses a second batch on a folder whose batch has not ended", () => {
    const db = file();
    const a = register(db, info("/a"), runs(1));
    expect(() => register(db, info("/a"), runs(1))).toThrow("running or waiting");
    a.end("finished");
    register(db, info("/a"), runs(1)).end("finished");
  });

  it("takes back the slots and the folder of a batch whose process was killed", async () => {
    const db = file();
    const module = pathToFileURL(resolve("research/batch/registry.ts")).href;
    const script = `
      const { register } = await import(${JSON.stringify(module)});
      const batch = register(${JSON.stringify(db)}, ${JSON.stringify(info("/a"))}, ${JSON.stringify(runs(4))});
      for (const seq of [0, 1, 2]) batch.tryStart(seq, () => {});
      process.stdout.write("held");
      setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      await once(child.stdout, "data");
      const b = register(db, info("/b"), runs(1));
      expect(start(b, 0)).toBe(false);
      const gone = once(child, "exit");
      child.kill("SIGKILL");
      await gone;
      expect(start(b, 0)).toBe(true);
      register(db, info("/a"), runs(1)).end("finished");
      expect(rows(db, "SELECT end_reason FROM batches WHERE id = 1")).toEqual([{ end_reason: "dead" }]);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("is outside WEBHAND_HOME, and not the person's own in tests", () => {
    expect(registryFile()).toBe(process.env.WEBHAND_RESEARCH_BATCHES);
    // Only the path is asked for: nothing is written there.
    vi.stubEnv("WEBHAND_RESEARCH_BATCHES", "");
    vi.stubEnv("WEBHAND_HOME", tmpPath());
    expect(registryFile()).toBe(join(homedir(), ".webhand", "research", "batches.db"));
  });
});
