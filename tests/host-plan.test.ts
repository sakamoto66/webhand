import { describe, expect, test } from "vitest";
import { parseHostPlan } from "../src/commands/host-plan.ts";

describe("parseHostPlan", () => {
  test("reads the owner, what and either ending, in any case of the marker", () => {
    const stages = [
      " jev : Filter orders: pending; DONE WHEN the list is filtered ",
      "extract: Read every row; Output: rows as CSV",
      "agent: Sum the totals;output:one number",
      "person: Sign in; done when the account name is shown",
    ];
    expect(parseHostPlan(stages, ["unit: order"])).toEqual({
      stages: [
        { owner: "jev", what: "Filter orders: pending", done_when: "the list is filtered" },
        { owner: "extract", what: "Read every row", output: "rows as CSV" },
        { owner: "agent", what: "Sum the totals", output: "one number" },
        { owner: "person", what: "Sign in", done_when: "the account name is shown" },
      ],
      requirements: ["unit: order"],
    });
  });

  test("is null without either option, and either alone is enough", () => {
    expect(parseHostPlan([], [])).toBeNull();
    expect(parseHostPlan([], ["period: 2022"])).toEqual({ stages: [], requirements: ["period: 2022"] });
    expect(parseHostPlan(["jev: Go; output: page"], [])?.requirements).toEqual([]);
  });

  test.each([
    "Open the page; done when it is shown",
    "host: Open; done when shown",
    "Jev: Open; done when shown",
    "jev Open; done when shown",
    "jev: Open the page",
    "jev: Open, done when shown",
    "jev: ; done when shown",
    "jev: Open; done when ",
    "jev: Open; output:",
  ])("rejects %j", (stage) => {
    expect(() => parseHostPlan(["jev: Go; output: page", stage], [])).toThrow(/^--stage /);
  });
});
