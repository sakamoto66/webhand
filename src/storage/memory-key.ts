/**
 * Which remembered-experience file a page belongs to.
 * A development server's address says little about the app behind it: two projects both use localhost:3000, and one
 * app gets a new port on every start. So a local address is keyed by what the user declared (an approved site
 * profile, or $WIZ_BROWSER_MEMORY_SITE) or else by the project it was opened from. Public hosts keep the host as the key.
 */
import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { projectRoot } from "../core/workspace.ts";
import { pageShape } from "./memory-shape.ts";
import { matchPlaybooks } from "./playbook.ts";

/** A host with no meaning outside this machine or network: loopback, private ranges, link-local, `.localhost`. */
export function isLocalHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost") || name === "::1") return true;
  const parts = name.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a = 0, b = 0] = parts;
  return (
    a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)
  );
}

function short(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 8);
}

/** A stable id for the project the process runs in, or null outside any project. */
export function projectId(cwd = process.cwd()): string | null {
  const root = projectRoot(cwd);
  if (!root) return null;
  const folder = dirname(root);
  return `${
    basename(folder)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "project"
  }-${short(folder)}`;
}

function siteKey(id: string): string {
  return `sites/${id.toLowerCase().replace(/[^a-z0-9-]/g, "_")}`;
}

/** The page's shape and the key of the memory file that holds it. */
export function pageKey(url: unknown): { host: string; shape: string } | null {
  const page = pageShape(url);
  if (!page || typeof url !== "string") return null;
  const parsed = new URL(url);
  const local = parsed.protocol === "file:" || isLocalHostname(parsed.hostname);
  if (!local) return page;
  const declared = process.env.WIZ_BROWSER_MEMORY_SITE?.trim();
  if (declared) return { ...page, host: siteKey(declared) };
  const site = matchPlaybooks(url).matchedSite;
  if (site) return { ...page, host: siteKey(site.site) };
  const project = projectId();
  if (!project) return page;
  const where = parsed.protocol === "file:" ? `local-${short(dirname(fileURLToPath(parsed)))}` : page.host;
  return { ...page, host: `projects/${project}/${where}` };
}
