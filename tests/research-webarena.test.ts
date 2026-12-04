import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { resetShoppingAdminBookmarks, stripTaskSuppliedStartOptions } from "../research/webarena/commands.ts";
import { writeHtmlReport } from "../research/webarena/html.ts";
import { WebArenaError } from "../research/webarena/sites.ts";
import { tmpPath } from "./helpers.ts";

describe("stripTaskSuppliedStartOptions", () => {
  test("preserves clean start arguments without ignored flags", () => {
    const clean = ["--step", "Open home", "--value", "x", "--run"];
    expect(stripTaskSuppliedStartOptions(clean)).toEqual({
      args: clean,
      ignored: [],
    });
  });

  test("strips space-separated and =-separated --goal, --url, and --har while keeping remaining flags", () => {
    const input = [
      "--goal",
      "Custom goal",
      "--step",
      "Filter orders",
      "--url=https://example.invalid/",
      "--value",
      "pending",
      "--har",
      "custom.har",
      "--id",
      "sess-1",
      "--run",
    ];
    expect(stripTaskSuppliedStartOptions(input)).toEqual({
      args: ["--step", "Filter orders", "--value", "pending", "--id", "sess-1", "--run"],
      ignored: ["--goal", "--url", "--har"],
    });
  });

  test("strips a single empty task-supplied flag", () => {
    expect(stripTaskSuppliedStartOptions(["--goal=", "--run"])).toEqual({
      args: ["--run"],
      ignored: ["--goal"],
    });
  });
});

describe("resetShoppingAdminBookmarks", () => {
  test("deletes current ui_bookmark rows and parses ROW_COUNT", () => {
    let called: { file: string; args: string[] } | null = null;
    const result = resetShoppingAdminBookmarks({
      container: "custom_admin",
      exec: (file, args) => {
        called = { file, args };
        return "2\n";
      },
    });
    expect(called).toEqual({
      file: "docker",
      args: [
        "exec",
        "custom_admin",
        "mysql",
        "-N",
        "-B",
        "-u",
        "magentouser",
        "-pMyPassword",
        "magentodb",
        "-e",
        "DELETE FROM ui_bookmark WHERE identifier = 'current'; SELECT ROW_COUNT();",
      ],
    });
    expect(result).toEqual({ container: "custom_admin", deleted: 2 });
  });

  test("returns null when allowMissing is true and docker fails", () => {
    const result = resetShoppingAdminBookmarks({
      allowMissing: true,
      exec: () => {
        throw new Error("No such container");
      },
    });
    expect(result).toBeNull();
  });

  test("throws WebArenaError when allowMissing is false and docker fails", () => {
    expect(() =>
      resetShoppingAdminBookmarks({
        container: "missing_admin",
        allowMissing: false,
        exec: () => {
          throw new Error("No such container");
        },
      }),
    ).toThrow(WebArenaError);
  });
});

describe("writeHtmlReport", () => {
  test("shows who chose each step as the log says, claude in logs of earlier versions", () => {
    const dir = tmpPath();
    mkdirSync(join(dir, "1"));
    const step = { type: "step", attempt: 1, operation: "CLICK", action: "Search" };
    const lines = [
      { ...step, step: 1, decided_by: "claude" },
      { ...step, step: 2, decided_by: "host" },
    ];
    writeFileSync(join(dir, "1", "webhand.jsonl"), lines.map((x) => `${JSON.stringify(x)}\n`).join(""));
    writeHtmlReport(dir, {
      environments: {},
      agent_response_file_name: "agent_response.json",
      trace_file_name: "network.har",
      eval_result_file_name: "eval_result.json",
    });
    const html = readFileSync(join(dir, "1", "1.html"), "utf8");
    expect(html).toContain("Chosen by: claude /");
    expect(html).toContain("Chosen by: host /");
  });
});
