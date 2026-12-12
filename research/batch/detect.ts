/** Infers the host agent a batch was started from. */

import { execFileSync } from "node:child_process";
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
  if (env.ANTIGRAVITY_SOURCE_METADATA) return "agy";
  if (env.CLAUDE_CODE_SESSION_ID || env.CLAUDECODE) return "claude";
  if (env.OPENCODE || env.OPENCODE_SESSION_ID) return "opencode";
  if (env.PI_CODING_AGENT === "true" || env.AI_AGENT === "pi") return "pi";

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
    if (/^(?:agy(?:\..*)?|antigravity(?:-.*)?)$/.test(comm)) return "agy";
    if (/^claude(?:-.*)?$/.test(comm)) return "claude";
    if (/^opencode(?:-.*)?$/.test(comm)) return "opencode";
    if (/^pi(?:-.*)?$/.test(comm)) return "pi";
    if (!Number.isInteger(info.ppid) || info.ppid <= 1 || info.ppid === pid) break;
    pid = info.ppid;
  }

  if (env.ANTIGRAVITY_AGENTAPI_EXE) return "agy";
  return "claude";
}

/** The caller's selected OpenCode model in `provider/model#variant` form, for the child sessions. */
export function opencodeParentModel(env: Record<string, string | undefined> = process.env): string | null {
  const session = env.OPENCODE_SESSION_ID;
  if (!session) return null;
  try {
    const reply = JSON.parse(
      execFileSync("opencode", ["api", "get", `/api/session/${encodeURIComponent(session)}`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
    const model = reply.data?.model;
    if (typeof model?.id !== "string" || typeof model.providerID !== "string") return null;
    const variant = typeof model.variant === "string" && model.variant !== "default" ? `#${model.variant}` : "";
    return `${model.providerID}/${model.id}${variant}`;
  } catch {
    return null;
  }
}
