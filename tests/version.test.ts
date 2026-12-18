import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("no markdown page pins a version; pages say wiz-browser@latest or a placeholder", () => {
  const pages = execFileSync("git", ["ls-files", "-z", "--", "*.md"], { encoding: "utf8" })
    .split("\0")
    .filter((p) => Boolean(p) && existsSync(p));
  expect(pages).toContain("README.md");
  const pinned = pages.flatMap((path) =>
    readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, i) => (/\bwiz-browser@v?\d/.test(line) ? [`${path}:${i + 1}`] : [])),
  );
  expect(pinned).toEqual([]);
});
