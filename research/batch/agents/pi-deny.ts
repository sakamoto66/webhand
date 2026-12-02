/**
 * Pi has no per-path permission settings. This extension gives a WebArena run the same guard the other hosts get:
 * it blocks the read/write/edit tools and bash commands that touch the answer files or another run's records.
 * Bash may still name the run's own `out` folder, which its `--out-dir` needs; the path tools may not read it.
 * The batch loads it with `-e` only for WebArena and passes the paths in WEBHAND_PI_DENY as JSON.
 */

import { resolve } from "node:path";

interface ToolCallEvent {
  toolName: string;
  input: Record<string, unknown>;
}

interface PiApi {
  on(event: "tool_call", handler: (event: ToolCallEvent) => { block: true; reason: string } | undefined): void;
}

interface Deny {
  paths: string[];
  commands: string[];
  patterns: RegExp[];
}

function readDeny(): Deny | null {
  try {
    const parsed = JSON.parse(process.env.WEBHAND_PI_DENY ?? "{}");
    const paths = Array.isArray(parsed.paths) ? parsed.paths.filter((one: unknown) => typeof one === "string") : [];
    const commands = Array.isArray(parsed.commands)
      ? parsed.commands.filter((one: unknown) => typeof one === "string")
      : [];
    const patterns = Array.isArray(parsed.patterns)
      ? parsed.patterns
          .filter((one: unknown) => typeof one === "string")
          .flatMap((one: string) => {
            try {
              return [new RegExp(one)];
            } catch {
              return [];
            }
          })
      : [];
    return paths.length > 0 ? { paths, commands, patterns } : null;
  } catch {
    return null;
  }
}

const matches = (values: string[], value: string) => values.some((one) => value === one || value.startsWith(`${one}/`));

const inside = (deny: Deny, value: string) =>
  matches(deny.paths, value) || deny.patterns.some((one) => one.test(value));

/** A shell command may name `out` to write the run, so only the answer files and other runs' folders are checked. */
const inCommand = (deny: Deny, command: string) =>
  deny.commands.some((one) => command.includes(one)) || deny.patterns.some((one) => one.test(command));

export default function (pi: PiApi) {
  const deny = readDeny();
  if (!deny) return;
  pi.on("tool_call", (event) => {
    const path = event.input.path;
    const command = event.input.command;
    const blocked =
      typeof command === "string" ? inCommand(deny, command) : typeof path === "string" && inside(deny, resolve(path));
    return blocked
      ? { block: true, reason: "Reading a WebArena answer file or another run's records is not allowed." }
      : undefined;
  });
}
