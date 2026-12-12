/** Infers the host agent a batch was started from. */

import { execFileSync } from "node:child_process";
import { DEFAULT_AGENT, detectable } from "./agents/index.ts";
import type { AgentName, ProcessInfo } from "./types.ts";

const MAX_ANCESTOR_DEPTH = 10;

function readProcessPs(pid: number): ProcessInfo | null {
  try {
    const line = execFileSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const match = /^(\d+)\s+(.*)$/.exec(line);
    if (!match) return null;
    return { ppid: Number(match[1]), comm: match[2].trim() };
  } catch {
    return null;
  }
}

/** Infers the default host agent from the caller environment or ancestor process names. */
export function detectCallerAgent(
  env: Record<string, string | undefined> = process.env,
  readProcess: (pid: number) => ProcessInfo | null = readProcessPs,
  startPid: number = process.pid,
): AgentName {
  const hosts = detectable();
  for (const host of hosts) if (host.detect?.env(env)) return host.name;

  const visited = new Set<number>();
  let pid = startPid;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && Number.isInteger(pid) && pid > 1 && !visited.has(pid); depth++) {
    visited.add(pid);
    let info: ProcessInfo | null;
    try {
      info = readProcess(pid);
    } catch {
      break;
    }
    if (!info) break;
    const comm = info.comm.trim();
    for (const host of hosts) if (host.detect?.process.test(comm)) return host.name;
    if (!Number.isInteger(info.ppid) || info.ppid <= 1 || info.ppid === pid) break;
    pid = info.ppid;
  }

  for (const host of hosts) if (host.detect?.lateEnv?.(env)) return host.name;
  return DEFAULT_AGENT;
}
