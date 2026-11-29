import { describe, expect, test } from "vitest";
import { stripTaskSuppliedStartOptions } from "../research/webarena/commands.ts";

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
