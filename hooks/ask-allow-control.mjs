#!/usr/bin/env node
// PreToolUse hook for both MCP (`browser_do` with `allow_controls`) and shell CLI (`--allow-control`):
// A read-only session allowing a button outside a form is never approved on the agent's say-so alone.
// It reads the hook input (JSON) from stdin and prints the decision as JSON.

import { readFileSync } from "node:fs";

const FLAG = /(^|[\s"'])--allow-control(?=[\s="']|$)/;
const WEBHAND = /(^|[\s/"'])webhand(\.ts)?(@[\w.]+)?(?=[\s"']|$)/;

function formatDecision(format, names) {
  const shown = names.length ? names.map((n) => `「${n}」`).join("、") : "(a button)";
  const reason =
    `webhand read-only session: this lets webhand press ${shown}, a button outside a form whose effect is not visible. ` +
    "Approve only if pressing it is acceptable (it may record a consent or change something).";
  if (format === "antigravity") {
    return { decision: "force_ask", reason };
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: reason,
    },
  };
}

/** The decision for a hook input, or null when the call is not one to ask about. */
export function decide(input) {
  // 1. MCP tool calls: Claude Code (`mcp__webhand__browser_do`) or Antigravity (`call_mcp_tool` / `browser_do`)
  const claudeName = typeof input?.tool_name === "string" ? input.tool_name : "";
  if (claudeName.endsWith("browser_do")) {
    const controls = input?.tool_input?.allow_controls;
    if (Array.isArray(controls) && controls.length > 0) {
      return formatDecision("claude", controls.map(String));
    }
    return null;
  }

  const agyName = typeof input?.toolCall?.name === "string" ? input.toolCall.name : "";
  if (agyName === "call_mcp_tool" && input?.toolCall?.args?.ToolName === "browser_do") {
    const controls = input?.toolCall?.args?.Arguments?.allow_controls;
    if (Array.isArray(controls) && controls.length > 0) {
      return formatDecision("antigravity", controls.map(String));
    }
    return null;
  }

  // 2. Shell CLI calls: Claude Code `Bash` or Antigravity `run_command`
  let format = null;
  let command = null;
  if (claudeName === "Bash" && typeof input?.tool_input?.command === "string") {
    format = "claude";
    command = input.tool_input.command;
  } else if (agyName === "run_command" && typeof input?.toolCall?.args?.CommandLine === "string") {
    format = "antigravity";
    command = input.toolCall.args.CommandLine;
  }
  if (!format || !command) return null;
  if (!FLAG.test(command) || !WEBHAND.test(command)) return null;
  const names = [...command.matchAll(/--allow-control(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/g)].map(
    (m) => m[1] ?? m[2] ?? m[3],
  );
  return formatDecision(format, names);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let input = null;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    // Not JSON: nothing to decide.
  }
  const decision = decide(input);
  if (decision) process.stdout.write(`${JSON.stringify(decision)}\n`);
}
