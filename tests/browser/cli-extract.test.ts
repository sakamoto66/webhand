import { afterEach, beforeEach, expect, test } from "vitest";
import { cli, cliExit, readEvents, research, researchExit } from "../helpers.ts";
import { isolate } from "../jev.ts";

let log: string;
let cleanup: () => Promise<void>;

beforeEach(() => {
  ({ log, cleanup } = isolate());
});

afterEach(async () => {
  await cleanup();
});

test("extract reads the page, prints the page's own text, and logs counts but no values", async () => {
  await research("start", "--task", "plan_lowest");
  const links = await cli("extract", "table");
  expect(links.code).toBe(0);
  expect(links.out).toContain("31 | Flax | 20 GB | €12 | Choose Flax   (page, table 1, row 31)");
  expect(links.out).toContain("RESULT: COMPLETE");
  const mismatch = await cli("extract", "table", "--expect-count", "999", "--columns", "Plan,Monthly price");
  expect(mismatch.code).toBe(6);
  expect(mismatch.out).toContain("COUNT_MISMATCH  expected 999 observed");
  const none = await cli("extract", "link");
  expect(none.code).toBe(7);
  expect(none.out).toContain("RESULT: INCONCLUSIVE  none");
  const json = JSON.parse((await cli("extract", "table", "--format", "json")).out);
  expect(json.kind).toBe("table");
  expect(json.records[30]).toMatchObject({ Plan: "Flax" });
  const event = readEvents(log).find((e) => e.type === "extract");
  expect(event).toMatchObject({ kind: "table", result: "COMPLETE" });
  expect(JSON.stringify(event)).not.toContain("Flax");
  await research("finish", "--status", "abandoned");
});

test("extract needs a session and a known kind", async () => {
  expect(await cliExit("extract", "link")).toContain("No active session");
  await expect(cli("extract", "text", "--within", "sidebar")).rejects.toThrow(
    'argument --within: invalid choice: "sidebar" (choose from "main", "nav",',
  );
});

test("extract text --scroll scans visible screens without changing the action history", async () => {
  await research("start", "--task", "long_doc_answer");
  const { code, out } = await cli("extract", "text", "--scroll", "--max-scrolls", "1");
  expect(code).toBe(8);
  expect(out).toContain("RESULT: PARTIAL");
  expect(out).toContain("Stopped at the 1-scroll limit");
  const event = readEvents(log).find((e) => e.type === "extract");
  expect(event).toMatchObject({ kind: "text", result: "PARTIAL", scrolls: 1, stopped: "limit", restored: true });
  expect(event).not.toHaveProperty("text");
  expect(event).not.toHaveProperty("records");
  await research("finish", "--status", "abandoned");
});

test("extract text --scroll --contains finds a target at the end of a long document", async () => {
  await research("start", "--task", "long_doc_answer");
  const { code, out } = await cli("extract", "text", "--scroll", "--contains", "Final Audit Verification");
  expect(code).toBe(0);
  expect(out).toContain("RESULT: COMPLETE");
  expect(out).toContain("AUD-7492-QM");
  expect(out).toContain("screen 27");
  const event = readEvents(log).find((e) => e.type === "extract");
  expect(event).toMatchObject({ kind: "text", result: "COMPLETE", stopped: "bottom", restored: true });
  expect(event).not.toHaveProperty("text");
  await research("finish", "--status", "abandoned");
});

test("--scroll is limited to whole-document text and rejects invalid limits", async () => {
  await research("start", "--task", "plan_lowest");
  expect(await cliExit("extract", "table", "--scroll")).toContain("--scroll is only available with `extract text`");
  expect(await cliExit("extract", "text", "--scroll", "--max-scrolls", "101")).toContain(
    "--max-scrolls must be between 1 and 100",
  );
  expect(await cliExit("extract", "text", "--contains", "text")).toContain("--contains needs --scroll");
  await research("finish", "--status", "abandoned");
});

test("--read-only says what it refuses, and does not mix with a person's steps, files or a stray --allow-control", async () => {
  const started = await research("start", "--task", "plan_lowest", "--read-only");
  expect(started.out).toMatch(/READ-ONLY: actions that submit a non-GET form, attach a file, or press a button/);
  await research("finish", "--status", "abandoned");
  expect(await researchExit("start", "--task", "plan_lowest", "--allow-control", "More")).toContain(
    "--allow-control needs --read-only",
  );
  expect(
    await researchExit("start", "--task", "plan_lowest", "--read-only", "--step", "[person] Sign in", "--headed"),
  ).toContain("no [person] steps");
});
