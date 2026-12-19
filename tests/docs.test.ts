import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { describe, expect, test } from "vitest";

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter((path) => Boolean(path) && existsSync(path));
const pages = tracked.filter((path) => path.endsWith(".md"));

/** The page without fenced code, whose `#` lines and brackets are not headings or links. */
function prose(path: string): string {
  return readFileSync(path, "utf8").replace(/^( *)(```+)[^\n]*\n[\s\S]*?^\1\2 *$/gm, "");
}

function headings(path: string): { level: number; text: string }[] {
  return [...prose(path).matchAll(/^(#{1,6}) +(.+?) *$/gm)].map((found) => ({
    level: found[1].length,
    text: found[2],
  }));
}

/** GitHub's anchors: lower case, punctuation dropped, spaces to hyphens, repeats numbered. */
function anchors(path: string): Set<string> {
  const seen = new Map<string, number>();
  const all = new Set<string>();
  for (const { text } of headings(path)) {
    const slug = text
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
    const repeat = seen.get(slug) ?? 0;
    seen.set(slug, repeat + 1);
    all.add(repeat ? `${slug}-${repeat}` : slug);
  }
  return all;
}

function brokenLinks(path: string): string[] {
  const text = prose(path).replace(/`[^`\n]*`/g, "");
  const targets = [...text.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"/g)].map((found) => found[1] ?? found[2]);
  return targets.flatMap((target) => {
    if (/^[a-z][a-z+.-]*:/i.test(target)) return [];
    const [file, anchor] = target.split("#");
    const to = file ? normalize(join(dirname(path), decodeURIComponent(file))) : path;
    if (!existsSync(to)) return [`${path}: ${target}`];
    if (anchor && to.endsWith(".md") && !anchors(to).has(decodeURIComponent(anchor))) return [`${path}: ${target}`];
    return [];
  });
}

describe("documents", () => {
  test("every relative link and anchor leads somewhere", () => {
    expect(pages).toContain("docs/README.md");
    expect(pages.flatMap(brokenLinks)).toEqual([]);
  });

  test("file names are ASCII", () => {
    expect(tracked.filter((path) => !/^[\x20-\x7e]+$/.test(path))).toEqual([]);
  });

  test("user and contributor documents come in English and Japanese with the same headings", () => {
    const needPair = pages.filter((path) => /^(README|DEVELOPMENT)(\.ja)?\.md$|^docs\/(guide|reference)\//.test(path));
    expect(needPair.length).toBeGreaterThan(4);
    for (const path of needPair) {
      const other = path.endsWith(".ja.md") ? path.replace(/\.ja\.md$/, ".md") : path.replace(/\.md$/, ".ja.md");
      expect(existsSync(other), `${path} has no ${other}`).toBe(true);
      const levels = (page: string) => headings(page).map((heading) => heading.level);
      expect(levels(path), `${path} and ${other}`).toEqual(levels(other));
    }
  });

  test("design and research documents are in Japanese only", () => {
    expect(pages.filter((path) => /^docs\/(design|research)\/.*\.ja\.md$/.test(path))).toEqual([]);
  });
});
