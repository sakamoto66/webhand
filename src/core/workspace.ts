/**
 * Where wiz-browser keeps its playbooks, site memory, logs, and session state, like Claude Code's ~/.claude and .claude:
 *
 * user     $WIZ_BROWSER_HOME, or ~/.wiz-browser
 *   playbooks/       personal playbooks (<id>.toml) and site profiles (<site>/_site.toml)
 *   playbooks-state/ last recorded regression check verdicts per playbook
 *   memory/          site memory from earlier runs (per host, no typed values)
 *   runs/            run logs, which hold page text; old ones are removed (src/storage/runs.ts)
 *   state/           open sessions, saved profiles, and saved sign-ins (auth/)
 * project  the nearest .wiz-browser/ from the current directory up
 *   playbooks/       the same for this project; a project file wins over the user's
 *   playbooks-state/ check verdicts of this project's playbooks (kept out of git)
 *   memory/          site memory of local pages (kept out of git)
 *
 * The old name was webhand: a ~/.webhand is moved to ~/.wiz-browser once (src/core/legacy.ts), and a project's .webhand/ is still read.
 *
 * Sign-ins and logs never go into a project. The Jev key comes only from the environment (TYPESAFE_API_KEY).
 */

import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDir } from "./fs.ts";
import { adoptLegacyHome, LEGACY_FOLDER } from "./legacy.ts";

export type Scope = "project" | "user";
const FOLDER = ".wiz-browser";

function expandUser(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

/** The user's folder: $WIZ_BROWSER_HOME, or ~/.wiz-browser. */
export function home(): string {
  const set = process.env.WIZ_BROWSER_HOME;
  if (set) return resolve(expandUser(set));
  return resolve(adoptLegacyHome(join(homedir(), FOLDER)));
}

/** Where the session state and saved profiles live. */
export function stateHome(): string {
  return join(home(), "state");
}

/** The nearest existing .wiz-browser/ (or a .webhand/ from before the rename) from cwd up, stopping at the home directory. null when there is none. */
export function projectRoot(cwd = process.cwd()): string | null {
  const stop = homedir();
  const user = home();
  let dir = resolve(cwd);
  while (dir !== stop) {
    for (const name of [FOLDER, LEGACY_FOLDER]) {
      const candidate = join(dir, name);
      if (candidate !== user && isDir(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

const gitRoots = new Map<string, string | null>();

function gitRoot(cwd: string): string | null {
  if (!gitRoots.has(cwd)) gitRoots.set(cwd, findGitRoot(cwd));
  return gitRoots.get(cwd) ?? null;
}

function findGitRoot(cwd: string): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, stdio: ["ignore", "pipe", "ignore"] });
    return out.toString().trim() || null;
  } catch {
    return null;
  }
}

/** The .wiz-browser/ of the project the cwd is in (an existing one, or a git repository's); null outside any. */
export function projectHome(cwd = process.cwd()): string | null {
  const existing = projectRoot(cwd);
  if (existing) return existing;
  const root = gitRoot(cwd);
  return root ? join(root, FOLDER) : null;
}

/** Where a project's .wiz-browser/ is or will be: the nearest one, else the git root's, else the cwd's. */
export function projectWriteRoot(cwd = process.cwd()): string {
  return projectRoot(cwd) ?? join(gitRoot(cwd) ?? resolve(cwd), FOLDER);
}

/** The folder for a scope, whether or not it exists yet. */
export function scopeRoot(scope: Scope): string {
  return scope === "user" ? home() : projectWriteRoot();
}

/** Existing scopes to read, project first. */
export function roots(): { scope: Scope; dir: string }[] {
  const found: { scope: Scope; dir: string }[] = [];
  const project = projectRoot();
  if (project) found.push({ scope: "project", dir: project });
  found.push({ scope: "user", dir: home() });
  return found;
}
