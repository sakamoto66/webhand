/** A page's text as blocks Jev can be asked about. */

import type { Page } from "../core/types.ts";

/** Splits page text (and optional read layer) into compact blocks for parallel Jev relevance selection. */
export function textBlocks(page: Page, maxBlocks = 40): { key: string; text: string }[] {
  const sources: string[] = [];
  if (typeof page.text === "string" && page.text.trim()) sources.push(page.text);
  if (typeof page.read?.text === "string" && page.read.text.trim()) sources.push(page.read.text);
  const rawLines = sources
    .join("\n\n")
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const blocks: { key: string; text: string }[] = [];
  let buf = "";
  const flush = () => {
    if (!buf) return;
    if (blocks.length < maxBlocks) blocks.push({ key: String(blocks.length + 1), text: buf });
    buf = "";
  };
  for (const line of rawLines) {
    if (buf.length + line.length + 1 > 450 && buf.length >= 120) flush();
    buf = buf ? `${buf}\n${line}` : line;
  }
  flush();
  return blocks;
}
