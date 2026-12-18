/**
 * What a host that is given no deny rules of its own is stopped from: the shared part of the guard that agy (a
 * PreToolUse hook) and pi (an extension) run. The paths and command fragments come from the task's TaskGuard. This file
 * is loaded by those two hosts directly, so it imports nothing at run time but node's own modules.
 */

import { homedir } from "node:os";
import { resolve } from "node:path";
import type { TaskGuard } from "../types.ts";

export interface DenyRules {
  /** Files and folders the path tools may not touch. */
  paths: string[];
  /** Fragments a shell command may not contain. */
  commands: string[];
  /** Regular expressions neither a path nor a shell command may match. */
  patterns: string[];
}

/** A path as a shell may be given it: as it is, with `~` for the home folder, and with `$HOME`. */
function shellForms(path: string): string[] {
  const home = homedir();
  return path.startsWith(`${home}/`)
    ? [path, `~${path.slice(home.length)}`, `$HOME${path.slice(home.length)}`]
    : [path];
}

/**
 * Bash gets no `out`, because a run starts wiz-browser with `--out-dir` and that command would otherwise be blocked; the
 * path tools still cannot read it.
 */
export function denyRules(guard: TaskGuard): DenyRules {
  return {
    paths: [...guard.files, ...guard.folders],
    commands: [...guard.files, ...guard.commandFolders].flatMap(shellForms),
    patterns: guard.commands.map((pattern) => pattern.regex),
  };
}

const COMMAND_KEY = /^(command|commandline)$/i;
const MAX_PATH_LENGTH = 4096;

/** Every string in a tool call's input with the name of the field it is in. */
function strings(value: unknown, key = "", depth = 0): [string, string][] {
  if (typeof value === "string") return [[key, value]];
  if (depth > 3 || value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([name, one]) => strings(one, name, depth + 1));
}

const under = (paths: string[], path: string) => paths.some((one) => path === one || path.startsWith(`${one}/`));

/** True when a tool call's input names a path or runs a command the rules deny. Throws on a rule that is no pattern. */
export function blocked(rules: DenyRules, input: unknown, cwd: string): boolean {
  const patterns = rules.patterns.map((pattern) => new RegExp(pattern));
  return strings(input).some(([key, value]) => {
    if (COMMAND_KEY.test(key)) {
      return rules.commands.some((one) => value.includes(one)) || patterns.some((one) => one.test(value));
    }
    // Text that is no path, such as the content of a file being written, is not looked at.
    if (value.includes("\n") || value.length > MAX_PATH_LENGTH) return false;
    const path = resolve(cwd, value.replace(/^~(?=\/|$)/, homedir()));
    return under(rules.paths, path) || patterns.some((one) => one.test(path));
  });
}

export const REASON = "Reading the task's expected answers or another run's records is not allowed.";
