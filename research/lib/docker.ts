/** The docker calls and argument parsing of the research container (research/lib/cloakbrowser-container.ts). */

import { execFile } from "node:child_process";
import { SessionError } from "../../src/core/errors.ts";
import { quote } from "../../src/core/format.ts";
import { which } from "../../src/engines/process.ts";

function runDockerCommand(binary: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { timeout: timeoutMs, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
      if (error) {
        const detail = stderr.trim() || error.message;
        reject(new Error(detail));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

/** Replaced in unit tests, so they never invoke the real Docker daemon. */
export const dockerProbes = {
  binary(): string | null {
    return which("docker");
  },
  async runContainer(binary: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
    try {
      return await runDockerCommand(binary, args, timeoutMs, signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SessionError(`Docker container failed to start: ${message}`);
    }
  },
  async stopContainer(binary: string, name: string, timeoutSeconds: number): Promise<void> {
    try {
      await runDockerCommand(binary, ["stop", "-t", String(timeoutSeconds), name], (timeoutSeconds + 10) * 1000);
    } catch {
      // Container may already be gone (--rm) or stopped externally.
    }
  },
  async removeContainer(binary: string, name: string): Promise<void> {
    try {
      await runDockerCommand(binary, ["rm", "-f", name], 10_000);
    } catch {
      // Container may already be gone (--rm) or stopped externally.
    }
  },
};

/** Splits shell-style whitespace-delimited arguments with basic single/double quote support. */
export function parseDockerArgs(raw: string | undefined): string[] {
  const input = raw?.trim();
  if (!input) return [];
  const tokens: string[] = [];
  let current = "";
  let quoteChar: "'" | '"' | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoteChar) {
      if (ch === quoteChar) quoteChar = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quoteChar = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (quoteChar) throw new SessionError(`Unterminated quote in Docker arguments: ${quote(input)}`);
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function usesHostNetwork(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--network=host" || a === "--net=host") return true;
    if ((a === "--network" || a === "--net") && args[i + 1] === "host") return true;
  }
  return false;
}
