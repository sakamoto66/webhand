/**
 * Read-only environment diagnostic command (`webhand doctor`).
 * Checks Node, Chrome, TYPESAFE_API_KEY, playbooks, and site memory without calling paid APIs unless `--vision` is passed.
 */

import type { Args } from "../args.ts";
import { packageVersion } from "../core/fs.ts";
import { checkWindowsChrome, probes as chromeProbes, listProfiles } from "../engines/chrome.ts";
import { shellProbe } from "../engines/headless-shell.ts";
import { which } from "../engines/process.ts";
import { JevPolicy } from "../policies/jev.ts";
import * as auth from "../storage/auth.ts";
import { SiteMemory } from "../storage/memory.ts";
import { listPlaybooks } from "../storage/playbook.ts";
import * as session from "../storage/session.ts";
import { deps, FAILED, OK, print } from "./context.ts";
import { chromeEngineOption } from "./options.ts";
import type { CommandDef } from "./types.ts";

const MIN_NODE_MAJOR = 22;
/** Valid 1x1 white JPEG for opt-in `--vision` connectivity probe. */
const TINY_JPEG_BASE64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

type DoctorStatus = "OK" | "WARN" | "FAIL" | "INFO";

interface DoctorCheck {
  name: string;
  status: DoctorStatus;
  detail: string;
  fix?: string;
}

export interface DoctorReport {
  version: string;
  ready: boolean;
  checks: DoctorCheck[];
}

/** Host probes replaced in tests so diagnostics never depend on the runner's PATH or Node binary. */
export const doctorProbes = {
  nodeVersion(): string {
    return process.versions.node;
  },
  linuxChrome(): string | null {
    return which("google-chrome");
  },
};

function checkNode(): DoctorCheck {
  const raw = doctorProbes.nodeVersion();
  const major = Number.parseInt(raw.split(".")[0] ?? "", 10);
  if (Number.isFinite(major) && major >= MIN_NODE_MAJOR) {
    return { name: "node", status: "OK", detail: `v${raw} (>= ${MIN_NODE_MAJOR})` };
  }
  return {
    name: "node",
    status: "FAIL",
    detail: `v${raw} (requires Node.js ${MIN_NODE_MAJOR} or later)`,
    fix: `Install Node.js ${MIN_NODE_MAJOR} or later.`,
  };
}

function checkApiKey(): DoctorCheck {
  const key = process.env.TYPESAFE_API_KEY?.trim() ?? "";
  const model = process.env.TYPESAFE_MODEL?.trim();
  const modelLabel = model ? model : "jev-latest (default)";
  if (key.length > 0) {
    return { name: "typesafe_api_key", status: "OK", detail: `set (model: ${modelLabel})` };
  }
  return {
    name: "typesafe_api_key",
    status: "FAIL",
    detail: "not set",
    fix: "Export TYPESAFE_API_KEY in your shell profile (e.g. export TYPESAFE_API_KEY=...) and restart your coding agent.",
  };
}

function checkChrome(engine: string): { check: DoctorCheck; resolved: string | null } {
  if (engine === "chrome:windows") {
    const reason = checkWindowsChrome();
    if (reason !== null) {
      return {
        resolved: null,
        check: {
          name: "chrome",
          status: "FAIL",
          detail: `Cannot use the Windows Chrome: ${reason}`,
          fix: "Use --engine chrome, or enable mirrored networking on WSL for Windows Chrome.",
        },
      };
    }
    const exe = chromeProbes.windowsChrome();
    if (exe) {
      return { resolved: "windows", check: { name: "chrome", status: "OK", detail: `windows (${exe})` } };
    }
    return {
      resolved: null,
      check: {
        name: "chrome",
        status: "FAIL",
        detail: "chrome.exe was not found on Windows",
        fix: "Install Google Chrome on Windows or pass --engine chrome.",
      },
    };
  }

  const bin = doctorProbes.linuxChrome();
  if (bin) {
    return { resolved: "linux", check: { name: "chrome", status: "OK", detail: `linux (${bin})` } };
  }

  const fix = chromeProbes.onWsl()
    ? "Install google-chrome in WSL, or use --engine chrome:windows with networkingMode=mirrored in %USERPROFILE%\\.wslconfig."
    : "Install Google Chrome so `google-chrome` is available on PATH.";
  return { resolved: null, check: { name: "chrome", status: "FAIL", detail: "google-chrome was not found", fix } };
}

function checkHeadlessShell(): DoctorCheck {
  const bin = shellProbe.binary();
  if (bin) {
    return { name: "headless_shell", status: "OK", detail: `installed (${bin})` };
  }
  return { name: "headless_shell", status: "INFO", detail: "not installed (headless runs will use Chrome)" };
}

function checkWorkspace(resolvedChrome: string | null): DoctorCheck {
  const playbooks = listPlaybooks();
  const approved = playbooks.filter((p) => p.status === "approved").length;
  const draft = playbooks.length - approved;
  const memoryHosts = new SiteMemory().hosts().length;
  const profiles = resolvedChrome ? listProfiles(resolvedChrome).length : 0;
  const logins = auth.names().length;
  const sessions = session.active().length;
  const detail = [
    `${playbooks.length} playbook(s) (${approved} approved, ${draft} draft)`,
    `${memoryHosts} remembered site(s)`,
    `${profiles} saved profile(s)`,
    `${logins} saved login(s)`,
    `${sessions} active session(s)`,
  ].join(", ");
  return { name: "workspace", status: "OK", detail };
}

async function checkVision(): Promise<DoctorCheck> {
  const policy = deps.policy();
  try {
    if (!policy.locateBox) {
      return { name: "jev_vision", status: "FAIL", detail: "policy does not implement locateBox" };
    }
    const res = await policy.locateBox(TINY_JPEG_BASE64, "Check whether a blank white square is visible");
    return {
      name: "jev_vision",
      status: "OK",
      detail: `vision API responded (model: ${String(policy.config().chooser ?? "jev")}, visible=${res.visible.toFixed(2)})`,
    };
  } catch (error) {
    return {
      name: "jev_vision",
      status: "FAIL",
      detail: error instanceof Error ? error.message : String(error),
      fix: "Verify TYPESAFE_API_KEY and a vision-capable model (e.g. TYPESAFE_MODEL=jev-latest or jev-1.14.0).",
    };
  } finally {
    if (policy instanceof JevPolicy) await policy.close();
    else await policy.close?.();
  }
}

async function runDoctor(engine = "chrome", vision = false): Promise<DoctorReport> {
  const chrome = checkChrome(engine);
  const checks: DoctorCheck[] = [
    checkNode(),
    chrome.check,
    checkHeadlessShell(),
    checkApiKey(),
    checkWorkspace(chrome.resolved),
  ];
  if (vision) checks.push(await checkVision());
  return {
    version: packageVersion(),
    ready: checks.every((c) => c.status !== "FAIL"),
    checks,
  };
}

export const doctorCommand: CommandDef = {
  name: "doctor",
  session: "none",
  spec: () => ({
    help: "Check Node.js, Chrome, TYPESAFE_API_KEY, playbooks, and optional Jev Vision (--vision)",
    options: [
      chromeEngineOption(),
      { name: "vision", type: "boolean", default: false, help: "Send a 1x1 test image to verify Jev Vision box API" },
      { name: "json", type: "boolean", default: false, help: "Output diagnostics as JSON" },
    ],
  }),
  async run(args: Args) {
    const report = await runDoctor(args.engine ?? "chrome", Boolean(args.vision));
    if (args.json) {
      print(JSON.stringify(report, null, 2));
    } else {
      print(`webhand ${report.version} doctor`);
      for (const c of report.checks) {
        print(`  [${c.status.padEnd(4)}] ${c.name}: ${c.detail}`);
        if (c.fix) print(`         fix: ${c.fix}`);
      }
      print(report.ready ? "READY" : "NOT READY");
    }
    return report.ready ? OK : FAILED;
  },
};
