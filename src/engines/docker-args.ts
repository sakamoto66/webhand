/** Argument, URL, port, and network-flag parsing helpers for Docker-backed CDP engines. */

import { SessionError } from "../core/errors.ts";
import { quote } from "../core/format.ts";

const VALID_CDP_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:"]);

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

export function validateEndpointUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SessionError(`${label} expected a valid CDP URL (http/https/ws/wss), got ${quote(raw)}`);
  }
  if (!VALID_CDP_PROTOCOLS.has(parsed.protocol)) {
    throw new SessionError(`${label} expected an http/https/ws/wss CDP URL, got ${quote(raw)}`);
  }
  return parsed.toString();
}

export function resolvePort(raw: string | undefined, fallback: number, envName?: string): number {
  if (!raw?.trim()) return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new SessionError(`${envName ?? "Docker port"} must be a TCP port (1-65535), got ${quote(raw)}`);
  }
  const port = Number.parseInt(raw.trim(), 10);
  if (port < 1 || port > 65535) {
    throw new SessionError(`${envName ?? "Docker port"} must be between 1 and 65535, got ${quote(raw)}`);
  }
  return port;
}

export function hasNetworkFlag(args: string[]): boolean {
  return args.some((a) => a === "--network" || a === "--net" || a.startsWith("--network=") || a.startsWith("--net="));
}

export function usesHostNetwork(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--network=host" || a === "--net=host") return true;
    if ((a === "--network" || a === "--net") && args[i + 1] === "host") return true;
  }
  return false;
}
