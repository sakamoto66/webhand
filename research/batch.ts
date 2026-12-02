/**
 * Runs research tasks (tasks/ or WebArena-Verified), each in a new interactive host session (claude or agy), in a new
 * herdr tab with --parallel panes and a research/progress.ts pane, and appends one line per run to DIR/results.jsonl.
 * Not shipped. Run from the repository root:
 * `node research/batch.ts (--tasks A,B | --webarena 0,11) [--model MODEL] --out DIR [--agent claude|agy|opencode] [--repeat N]
 * [--parallel N] [--serial A,B] [--full]`
 * When --agent is omitted, it is detected from the caller (Antigravity -> agy, Claude Code -> claude, OpenCode -> opencode, else claude).
 * When --model is omitted, claude and agy use their default model; opencode uses the model its caller's session has
 * selected when the batch starts (from /api/session/{OPENCODE_SESSION_ID}), or none when there is no caller session.
 * --serial names the tasks that run one at a time after all the others (those that change data a site shares).
 * It stops on uncommitted files, and when DIR/results.jsonl or the next run is not on the commit it started on.
 */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { startCloakBrowserContainer } from "../src/engines/cloakbrowser.ts";
import { listTasks } from "./tasks.ts";
import { resetShoppingAdminBookmarks } from "./webarena/commands.ts";
import { loadConfig } from "./webarena/config.ts";
import { listTasksPublic, resolveDatasetPath } from "./webarena/dataset.ts";

const TIMEOUT_MS = 20 * 60_000;
const SETTLE_MS = 60_000; // After run_end, how long the host may take to write its report (its tokens count too).
const POLL_MS = 5_000;
const CLAUDE_TOKENS = [
  "input_tokens",
  "output_tokens",
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
] as const;
const AGY_TOKENS = ["input_tokens", "output_tokens", "cache_read_tokens"] as const;
const OPENCODE_TOKENS = [
  "tokens_input",
  "tokens_output",
  "tokens_reasoning",
  "tokens_cache_read",
  "tokens_cache_write",
] as const;
type TokenCounts = Record<string, number>;
type AgentName = "claude" | "agy" | "opencode";
// biome-ignore lint/suspicious/noExplicitAny: log, transcript and result lines are untyped JSON.
type Json = any;
const AUTO_ANSWER = join(import.meta.dirname, "auto-answer.ts");
const MAX_ANCESTOR_DEPTH = 10;

interface ProcessInfo {
  comm: string;
  ppid: number;
}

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
    if (!Number.isInteger(info.ppid) || info.ppid <= 1 || info.ppid === pid) break;
    pid = info.ppid;
  }

  if (env.ANTIGRAVITY_AGENTAPI_EXE) return "agy";
  return "claude";
}

/** The caller's selected OpenCode model in `provider/model#variant` form, for the child sessions. */
function opencodeParentModel(env: Record<string, string | undefined> = process.env): string | null {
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

interface Job {
  /** The name in results.jsonl and in the run log: a tasks/ name, or webarena_ID. */
  task: string;
  /** The WebArena task ID; null for a tasks/ task. */
  id: number | null;
}

/** The same for lean and full. Without the session named, the webhand skill asks for it and nothing answers. */
const prompt = (job: Job, out: string) =>
  job.id === null
    ? `/webhand-research ${job.task} (session: new)`
    : `/webhand-webarena-research ${job.id} (session: new) Pass --out-dir ${out} to start. Do not pass --eval.`;

export interface Deps {
  herdr(args: string[]): string;
  sleep(ms: number): Promise<unknown>;
  now(): number;
  defaultAgent(): AgentName;
  parentModel(): string | null;
  claudeDir: string;
  claudeVersion(): string;
  agyDir: string;
  agyVersion(): string;
  opencodeDb: string;
  opencodeVersion(): string;
  /** The IDs in the WebArena dataset. */
  webarenaIds(): number[];
  /** Runs research/webarena.ts and returns its output. */
  webarena(args: string[]): string;
  /** Clears Magento Admin's persistent `ui_bookmark` grid state between WebArena arms/serial tasks. */
  resetWebArenaBookmarks?: () => { container: string; deleted: number } | null;
  /** Starts a parent-managed disposable CloakBrowser container so license secrets stay out of child panes. */
  startCloakBrowser?: (options?: {
    fixtureDirs?: { hostPath: string; mountPath: string }[];
  }) => Promise<{ url: string; fixtureBaseUrl?: string; stop(): Promise<void> }>;
  git(...args: string[]): string;
  out(text: string): void;
}

const defaults: Deps = {
  herdr: (args) => execFileSync("herdr", args, { encoding: "utf8" }),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  now: Date.now,
  defaultAgent: () => detectCallerAgent(),
  parentModel: () => opencodeParentModel(),
  claudeDir: process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
  claudeVersion: () => execFileSync("claude", ["--version"], { encoding: "utf8" }).trim(),
  agyDir: process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), ".gemini", "antigravity-cli"),
  agyVersion: () => execFileSync("agy", ["--version"], { encoding: "utf8" }).trim(),
  opencodeDb: process.env.OPENCODE_DB || join(homedir(), ".local", "share", "opencode", "opencode.db"),
  opencodeVersion: () => execFileSync("opencode", ["--version"], { encoding: "utf8" }).trim(),
  webarenaIds: () => {
    const { config } = loadConfig(null);
    return listTasksPublic(resolveDatasetPath(config, null), config).tasks.map((task) => task.task_id);
  },
  webarena: (args) => execFileSync("node", ["research/webarena.ts", ...args], { encoding: "utf8" }),
  resetWebArenaBookmarks: () => resetShoppingAdminBookmarks({ allowMissing: true }),
  startCloakBrowser: (options) => startCloakBrowserContainer(options),
  git: (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim(),
  out: (text) => process.stdout.write(`${text}\n`),
};

/** The entries of a folder; none when it is missing or is a file. */
const list = (dir: string): string[] =>
  statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : [];
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

function jsonLines(file: string): Json[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return []; // A line still being written.
      }
    });
}

/** Claude Code's usage from the session's transcripts; a message is written once per content block, so count it once. */
function claudeTokens(claudeDir: string, session: string | null): TokenCounts | null {
  if (!session) return null;
  const projects = join(claudeDir, "projects");
  const files = list(projects).flatMap((project) => {
    const base = join(projects, project, session);
    const agents = list(join(base, "subagents")).map((name) => join(base, "subagents", name));
    return [`${base}.jsonl`, ...agents].filter((file) => existsSync(file));
  });
  const usage = new Map<string, Partial<Record<(typeof CLAUDE_TOKENS)[number], number>>>();
  for (const line of files.flatMap(jsonLines)) {
    if (line.type === "assistant" && line.message?.usage) usage.set(line.message.id, line.message.usage);
  }
  if (usage.size === 0) return null;
  const sum = (key: (typeof CLAUDE_TOKENS)[number]) =>
    [...usage.values()].reduce((total, one) => total + (one[key] ?? 0), 0);
  return Object.fromEntries(CLAUDE_TOKENS.map((key) => [key, sum(key)]));
}

/** Antigravity CLI's usage from the session's transcript and any invoked subagent transcripts. */
function agyTokens(agyDir: string, session: string | null): TokenCounts | null {
  if (!session) return null;
  const visited = new Set<string>();
  const entries: Partial<Record<(typeof AGY_TOKENS)[number], number>>[] = [];

  const collect = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const file = join(agyDir, "brain", id, ".system_generated", "logs", "transcript.jsonl");
    const lines = jsonLines(file);
    const perFile = new Map<string, Partial<Record<(typeof AGY_TOKENS)[number], number>>>();
    lines.forEach((line, index) => {
      if (
        line.type === "PLANNER_RESPONSE" &&
        (typeof line.input_tokens === "number" ||
          typeof line.output_tokens === "number" ||
          typeof line.cache_read_tokens === "number")
      ) {
        const key =
          line.step_index !== undefined && line.step_index !== null ? `step:${line.step_index}` : `line:${index}`;
        perFile.set(key, {
          input_tokens: typeof line.input_tokens === "number" ? line.input_tokens : 0,
          output_tokens: typeof line.output_tokens === "number" ? line.output_tokens : 0,
          cache_read_tokens: typeof line.cache_read_tokens === "number" ? line.cache_read_tokens : 0,
        });
      } else if (line.type === "GENERIC" && typeof line.content === "string") {
        for (const match of line.content.matchAll(/"conversationId"\s*:\s*"([^"]+)"/g)) {
          collect(match[1]);
        }
      }
    });
    entries.push(...perFile.values());
  };

  collect(session);
  if (entries.length === 0) return null;
  const sum = (key: (typeof AGY_TOKENS)[number]) => entries.reduce((total, one) => total + (one[key] ?? 0), 0);
  return Object.fromEntries(AGY_TOKENS.map((key) => [key, sum(key)]));
}

/** OpenCode's usage from the session row in its SQLite database. */
function opencodeTokens(db: string, session: string | null): TokenCounts | null {
  if (!session) return null;
  let row: Record<string, number> | null;
  try {
    row = JSON.parse(
      execFileSync(
        "sqlite3",
        [
          "-json",
          db,
          `SELECT tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write FROM session WHERE id='${session}';`,
        ],
        { encoding: "utf8" },
      ),
    )[0];
  } catch {
    return null;
  }
  if (!row) return null;
  return Object.fromEntries(OPENCODE_TOKENS.map((key) => [key, row[key] ?? 0]));
}

/** The run_end lines of a run's log: DIR/ID/webhand.jsonl for WebArena, else HOME/runs/STAMP/TASK.jsonl. */
function runEnds(job: Job, home: string, out: string): Json[] {
  const logs =
    job.id === null
      ? list(join(home, "runs")).map((stamp) => join(home, "runs", stamp, `${job.task}.jsonl`))
      : [join(out, String(job.id), "webhand.jsonl")];
  return logs.flatMap((log) =>
    jsonLines(log)
      .filter((line) => line.type === "run_end")
      .map((line) => ({ ...line, log })),
  );
}

interface Options {
  model: string | null;
  full: boolean;
  out: string;
}

function baseEnv(job: Job, home: string): Record<string, string> {
  const env: Record<string, string> = { WEBHAND_HOME: home };
  // A new pane does not get the caller's environment, so what the caller set is named here.
  for (const name of [
    "WEBHAND_SCREENSHOTS",
    "WEBHAND_ENGINE",
    "WEBHAND_OBSCURA",
    "WEBHAND_OBSCURA_ALLOW_PRIVATE",
    "WEBHAND_CLOAKBROWSER_URL",
    "WEBHAND_CLOAKBROWSER_IMAGE",
    "WEBHAND_CLOAKBROWSER_ARGS",
    "WEBHAND_CLOAKBROWSER_SEAT_WAIT_MS",
    "WEBHAND_STARTUP_MS",
  ]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  if (job.id !== null) {
    for (const name of ["WEBARENA_DATASET", "WEBARENA_CONFIG"]) {
      const value = process.env[name];
      if (value) env[name] = resolve(value);
    }
  }
  return env;
}

/** The --settings of one Claude Code run. */
function claudeSettings(job: Job, env: Record<string, string>, { full, out }: Options): string {
  // env goes into --settings too: a project's settings would otherwise override the process environment.
  // Without the user source, ~/.claude/CLAUDE.md is still found as a project file when the repository is under home.
  // AGENTS.md holds repo dev/test/lint rules that single-task batch runs do not need.
  const claudeMdExcludes = [join(homedir(), ".claude", "**"), resolve("AGENTS.md")];
  // Turned off so that no "Teach auto mode about your environment?" dialog opens once the work is done.
  const skillOverrides = { "auto-mode-setup": "off" };
  const lean = full ? {} : { disableBundledSkills: true };
  const answer = { type: "command", command: `node ${JSON.stringify(AUTO_ANSWER)}` };
  const hooks = { PreToolUse: [{ matcher: "AskUserQuestion", hooks: [answer] }] };
  // The files that hold expected answers or sign-ins, and other runs' records.
  const secrets = [env.WEBARENA_DATASET, env.WEBARENA_CONFIG].filter(Boolean);
  const folders = [resolve("state"), join(homedir(), ".webhand", "state"), join(homedir(), ".webhand", "runs"), out];
  const deny = [
    ...secrets.map((file) => `Read(/${file})`),
    ...folders.map((folder) => `Read(/${folder}/**)`),
    "Bash(*webarena-verified*.json*)",
    "Bash(*eval_result.json*)",
  ];
  const permissions = job.id === null ? {} : { permissions: { deny } };
  return JSON.stringify({ env, claudeMdExcludes, skillOverrides, hooks, ...permissions, ...lean });
}

/** The --settings of one Antigravity CLI run. */
function agySettings(job: Job, env: Record<string, string>, { out }: Options): string {
  const allow = ["command(node research/webhand.ts)", "command(node research/webarena.ts)"];
  const secrets = [env.WEBARENA_DATASET, env.WEBARENA_CONFIG].filter(Boolean);
  const folders = [resolve("state"), join(homedir(), ".webhand", "state"), join(homedir(), ".webhand", "runs"), out];
  const deny = [
    ...secrets.map((file) => `read_file(${file})`),
    ...folders.map((folder) => `read_file(${folder})`),
    "command(regex:.*webarena-verified.*\\.json.*)",
    "command(regex:.*eval_result\\.json.*)",
  ];
  const permissions = job.id === null ? { allow } : { allow, deny };
  return JSON.stringify({
    agentMode: "auto",
    // Linux terminal sandbox isolates 127.0.0.1 loopback and blocks Chrome CDP (e.g. verify() inside finish);
    // permissions.deny still takes precedence under Deny > Ask > Allow even with always-proceed.
    toolPermission: "always-proceed",
    artifactReviewPolicy: "always-proceed",
    trustedWorkspaces: [process.cwd()],
    permissions,
  });
}

interface AgentAdapter {
  name: AgentName;
  /** The default model; null names none, and the command passes no --model. */
  defaultModel: string | null;
  tokenKeys: readonly string[];
  profile(full: boolean): "lean" | "full";
  version(deps: Deps): string;
  createSession(): string | null;
  buildEnv(job: Job, home: string): Record<string, string>;
  buildCommand(job: Job, env: Record<string, string>, session: string | null, options: Options): string[];
  tokens(deps: Deps, session: string | null): TokenCounts | null;
  autoAnswers(home: string): number;
}

const claudeAdapter: AgentAdapter = {
  name: "claude",
  defaultModel: "haiku",
  tokenKeys: CLAUDE_TOKENS,
  profile: (full) => (full ? "full" : "lean"),
  version: (deps) => deps.claudeVersion(),
  createSession: () => randomUUID(),
  buildEnv: (job, home) => ({ ...baseEnv(job, home), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }),
  buildCommand: (job, env, session, options) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    // The prompt comes first: --tools takes several values and would swallow it.
    ...[
      "claude",
      prompt(job, options.out),
      "--model",
      options.model ?? "",
      "--session-id",
      session ?? "",
      "--strict-mcp-config",
    ],
    // The user's settings are left out, so the permission mode they might set is named here.
    ...["--setting-sources", "project", "--permission-mode", "auto"],
    ...(options.full ? [] : ["--tools", "Bash,Read,AskUserQuestion,Skill"]),
    ...["--settings", claudeSettings(job, env, options)],
  ],
  tokens: (deps, session) => claudeTokens(deps.claudeDir, session),
  autoAnswers: (home) => jsonLines(join(home, "auto_answers.jsonl")).length,
};

const agyAdapter: AgentAdapter = {
  name: "agy",
  defaultModel: "gemini-4-hydrogen-low",
  tokenKeys: AGY_TOKENS,
  profile: () => "full",
  version: (deps) => deps.agyVersion(),
  createSession: () => null,
  buildEnv: baseEnv,
  buildCommand: (job, env, _session, options) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    ...["agy", "-i", prompt(job, options.out), "--model", options.model ?? "", "--mode", "auto"],
    ...["--settings", agySettings(job, env, options)],
  ],
  tokens: (deps, session) => agyTokens(deps.agyDir, session),
  autoAnswers: () => 0,
};

const opencodeAdapter: AgentAdapter = {
  name: "opencode",
  defaultModel: null,
  tokenKeys: OPENCODE_TOKENS,
  profile: () => "full",
  version: (deps) => deps.opencodeVersion(),
  createSession: () => null,
  buildEnv: baseEnv,
  buildCommand: (job, env, _session, options) => [
    "env",
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
    ...["opencode", "run", prompt(job, options.out), "--auto"],
    // A model is named only when the caller names one.
    ...(options.model ? ["--model", options.model] : []),
  ],
  tokens: (deps, session) => opencodeTokens(deps.opencodeDb, session),
  autoAnswers: () => 0,
};

const ADAPTERS: Record<AgentName, AgentAdapter> = { claude: claudeAdapter, agy: agyAdapter, opencode: opencodeAdapter };

/** One run: starts the host session in the pane and waits for run_end or the time limit. The caller replaces the pane. */
async function runTask(job: Job, home: string, pane: string, options: Options, adapter: AgentAdapter, deps: Deps) {
  let session: string | null = adapter.createSession();
  const started = deps.now();
  let launched = false;
  let end: Json = null;
  let blocked = false;
  let reason = "timeout";
  let error: string | undefined;
  let managedBrowser: { url: string; fixtureBaseUrl?: string; stop(): Promise<void> } | null = null;
  try {
    mkdirSync(home, { recursive: true });
    const env = adapter.buildEnv(job, home);
    if (
      process.env.WEBHAND_ENGINE === "cloakbrowser" &&
      !process.env.WEBHAND_CLOAKBROWSER_URL &&
      deps.startCloakBrowser
    ) {
      const fixtureDirs =
        job.id === null && !process.env.WEBHAND_RESEARCH_BASE_URL
          ? ["tasks/fixtures", "research/sites"]
              .filter((dir) => existsSync(resolve(dir)))
              .map((dir) => ({ hostPath: resolve(dir), mountPath: dir }))
          : [];
      managedBrowser = await deps.startCloakBrowser(fixtureDirs.length > 0 ? { fixtureDirs } : undefined);
      env.WEBHAND_CLOAKBROWSER_URL = managedBrowser.url;
      if (managedBrowser.fixtureBaseUrl) env.WEBHAND_RESEARCH_BASE_URL = managedBrowser.fixtureBaseUrl;
    }
    const command = adapter.buildCommand(job, env, session, options);
    // An earlier, interrupted run of a WebArena task leaves its log in the same folder.
    const before = runEnds(job, home, options.out).length;
    deps.herdr(["pane", "run", pane, command.map(quote).join(" ")]);
    launched = true;
    const pollPane = () => {
      const paneInfo = JSON.parse(deps.herdr(["pane", "get", pane])).result.pane;
      const value = paneInfo.agent_session?.value;
      if (!session && typeof value === "string" && value) session = value;
      return paneInfo.agent_status as string;
    };
    let state = "";
    while (!end && deps.now() - started < TIMEOUT_MS) {
      await deps.sleep(POLL_MS);
      end = runEnds(job, home, options.out)[before] ?? null;
      state = pollPane();
      blocked ||= state === "blocked"; // A permission prompt or a question in text. Nothing answers it here.
    }
    if (end) {
      reason = "run_end";
      const limit = deps.now() + SETTLE_MS;
      while (state === "working" && deps.now() < limit) {
        await deps.sleep(POLL_MS);
        state = pollPane();
        blocked ||= state === "blocked";
      }
    } else if (state === "blocked") reason = "needs_input";
  } catch (caught) {
    if (!end) reason = launched ? "herdr_error" : "launch_failed";
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (managedBrowser) await managedBrowser.stop();
  }
  return {
    verified: end?.verified ?? null,
    status: end?.status ?? null,
    attempts: end?.attempts ?? null,
    duration_ms: deps.now() - started,
    tokens: adapter.tokens(deps, session),
    end_reason: reason,
    blocked,
    auto_answers: adapter.autoAnswers(home),
    session_id: session,
    log: end?.log ?? null,
    ...(error ? { error } : {}),
  };
}

const paneId = (reply: string, key: "pane" | "root_pane"): string => JSON.parse(reply).result[key].pane_id;

/**
 * A new herdr tab in the workspace the batch is started from (else herdr's current one): the progress board in its
 * first pane, and one shell pane per parallel run.
 */
function openPanes(count: number, board: string[], deps: Deps) {
  const cwd = ["--cwd", process.cwd(), "--no-focus"];
  const here = process.env.HERDR_WORKSPACE_ID;
  const tab = ["tab", "create", ...(here ? ["--workspace", here] : []), "--label", "batch", ...cwd];
  const root = paneId(deps.herdr(tab), "root_pane");
  const split = (from: string, direction: string) =>
    paneId(deps.herdr(["pane", "split", from, "--direction", direction, ...cwd]), "pane");
  const slots = [split(root, "down")];
  while (slots.length < count) slots.push(split(slots[slots.length - 1], "right"));
  deps.herdr(["pane", "run", root, board.map(quote).join(" ")]);
  const close = (pane: string) => {
    try {
      deps.herdr(["pane", "close", pane]);
    } catch {
      deps.out(`WARNING: could not close pane ${pane}`);
    }
  };
  /** Ends the session in a slot: a new shell takes its place before its pane closes, so the layout stays. */
  const renew = (slot: number) => {
    const used = slots[slot];
    try {
      slots[slot] = split(used, "down");
    } catch {
      deps.out(`WARNING: could not replace pane ${used}`);
    }
    close(used);
  };
  return { slots, renew, closeSlots: () => slots.forEach(close) };
}

function agentVersion(adapter: AgentAdapter, deps: Deps): string | null {
  try {
    return adapter.version(deps);
  } catch {
    return null; // The launch will record its own failure.
  }
}

/** HEAD, refused with uncommitted or untracked files: they change the conditions and the commit does not show them. */
function cleanCommit(deps: Deps): string {
  const changed = deps.git("status", "--porcelain", "--untracked-files=normal");
  if (changed) throw new Error(`Commit, stash or ignore these files first:\n${changed}`);
  return deps.git("rev-parse", "HEAD");
}

const USAGE =
  "usage: node research/batch.ts (--tasks A,B | --webarena 0,11) [--model MODEL] --out DIR [--agent claude|agy|opencode] " +
  "[--repeat N] [--parallel N] [--serial A,B] [--full]";

const split = (text: string | undefined) => (text ?? "").split(",").filter(Boolean);

function jobs(tasks: string[], webarena: string[], deps: Deps): Job[] {
  if (webarena.length === 0) {
    const unknown = tasks.filter((task) => !listTasks().includes(task));
    if (unknown.length > 0) throw new Error(`Unknown task: ${unknown.join(", ")} (run from the repository root)`);
    return tasks.map((task) => ({ task, id: null }));
  }
  const known = new Set(deps.webarenaIds().map(String));
  const unknown = webarena.filter((id) => !known.has(id));
  if (unknown.length > 0) throw new Error(`Unknown WebArena task ID: ${unknown.join(", ")}`);
  return webarena.map((id) => ({ task: `webarena_${id}`, id: Number(id) }));
}

export async function batch(argv: string[], deps: Deps = defaults): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      tasks: { type: "string" },
      webarena: { type: "string" },
      agent: { type: "string" },
      repeat: { type: "string", default: "1" },
      parallel: { type: "string", default: "3" },
      serial: { type: "string" },
      model: { type: "string" },
      out: { type: "string" },
      full: { type: "boolean", default: false },
    },
  });
  const { full } = values;
  const agentRaw = values.agent ?? deps.defaultAgent();
  if (agentRaw !== "claude" && agentRaw !== "agy" && agentRaw !== "opencode") throw new Error(USAGE);
  const agent: AgentName = agentRaw;
  const adapter = ADAPTERS[agent];
  // Snapshot when verification starts, so the children use the model the parent has selected right now.
  const model = values.model ?? (agent === "opencode" ? deps.parentModel() : adapter.defaultModel);
  const repeat = Number(values.repeat);
  const parallel = Number(values.parallel);
  const positive = (n: number) => Number.isInteger(n) && n >= 1;
  const given = [values.tasks, values.webarena].filter(Boolean).length;
  // An agent with a default model needs one; opencode omits it unless the caller names one.
  const needsModel = adapter.defaultModel !== null;
  if (given !== 1 || !values.out || !positive(repeat) || !positive(parallel) || (needsModel && !model))
    throw new Error(USAGE);
  const webarena = split(values.webarena);
  if (webarena.length > 0 && repeat !== 1) {
    throw new Error("--repeat is not for --webarena: a task's output folder holds one run. Use another --out.");
  }
  if (new Set(webarena).size !== webarena.length) throw new Error("--webarena lists a task twice");
  const listed = webarena.length > 0 ? webarena : split(values.tasks);
  const serial = new Set(split(values.serial));
  const stray = [...serial].filter((name) => !listed.includes(name));
  if (stray.length > 0) throw new Error(`--serial names a task that is not run: ${stray.join(", ")}`);
  const all = jobs(split(values.tasks), webarena, deps);
  const out = resolve(values.out);
  const results = join(out, "results.jsonl");
  if (!relative(process.cwd(), out).startsWith("..")) {
    try {
      deps.git("check-ignore", "-q", results);
    } catch {
      throw new Error("--out must be outside the repository or ignored by git");
    }
  }
  const commit = cleanCommit(deps);
  const existing = jsonLines(results);
  const other = existing.find((row) => row.commit !== commit);
  if (other) throw new Error(`${results} has a run of commit ${other.commit}, not HEAD ${commit}. Use a new --out.`);
  const otherAgent = existing.find((row) => (row.agent ?? "claude") !== agent);
  if (otherAgent) {
    throw new Error(`${results} has a run of agent ${otherAgent.agent ?? "claude"}, not ${agent}. Use a new --out.`);
  }
  deps.herdr(["pane", "list"]); // Stops here, with nothing recorded, when herdr is not available.
  mkdirSync(out, { recursive: true });
  const profile = adapter.profile(full);
  const rows: Json[] = [];
  const queued: { job: Job; key: Json }[] = [];
  const later: typeof queued = [];
  for (let n = 1; n <= repeat; n++) {
    for (const job of all) {
      const key = { agent, task: job.task, n, profile, model };
      const row = existing.find((one) =>
        Object.entries(key).every(([k, v]) => (k === "agent" ? (one.agent ?? "claude") : one[k]) === v),
      );
      if (row) rows.push(row);
      else (serial.has(job.id === null ? job.task : String(job.id)) ? later : queued).push({ job, key });
    }
  }
  const pending = [...queued, ...later];
  if (pending.length > 0) {
    const resetBookmarks = () => {
      const result = deps.resetWebArenaBookmarks?.();
      if (result && result.deleted > 0) {
        deps.out(`RESET_BOOKMARKS container=${result.container} deleted=${result.deleted}`);
      }
    };
    let ranWebArenaTask = false;
    if (webarena.length > 0) resetBookmarks();
    const since = new Date(deps.now()).toISOString();
    const names = pending.map(({ job }) => job.task).join(",");
    const board = ["node", "research/progress.ts", "--tasks", names, "--since", since, "--dir", out];
    const panes = openPanes(Math.min(parallel, pending.length), board, deps);
    let failure: unknown = null;
    /** Takes the next run until the queue is empty, or until any slot has stopped the batch. */
    const work = async (queue: typeof queued, slot: number) => {
      while (!failure && queue.length > 0) {
        const { job, key } = queue.shift() as (typeof queued)[number];
        try {
          if (job.id !== null) {
            if (ranWebArenaTask && (parallel === 1 || queue === later)) resetBookmarks();
            ranWebArenaTask = true;
          }
          // A new home for every run, so a log left by an interrupted run is never taken for this one.
          const home = join(out, "homes", `${job.task}-${key.n}-${randomUUID().slice(0, 8)}`);
          if (cleanCommit(deps) !== commit) throw new Error(`HEAD moved from ${commit} during the batch. Stopped.`);
          deps.out(`RUN ${job.task} #${key.n} (${profile})`);
          const version = agentVersion(adapter, deps);
          const versions = {
            agent_version: version,
            ...(agent === "claude" ? { claude_version: version } : {}),
            ...(agent === "opencode" ? { opencode_version: version } : {}),
            batch_node_version: process.version,
          };
          const run = await runTask(job, home, panes.slots[slot], { model, full, out }, adapter, deps);
          const row = { ...key, commit, ...versions, serial: queue === later, ...run };
          appendFileSync(results, `${JSON.stringify(row)}\n`);
          const result = job.id === null ? `verified=${row.verified}` : `status=${row.status}`;
          deps.out(`  ${job.task} #${key.n} ${result} end_reason=${row.end_reason} blocked=${row.blocked}`);
          rows.push(row);
          panes.renew(slot);
        } catch (caught) {
          failure = caught;
        }
      }
    };
    await Promise.all(panes.slots.map((_, slot) => work(queued, slot)));
    await work(later, 0);
    panes.closeSlots();
    if (failure) throw failure;
  }
  if (webarena.length > 0) {
    // Scores are WebArena-Verified's, not tasks/' verify().
    deps.out(deps.webarena(["eval", "--output-dir", out, "--task-ids", webarena.join(",")]));
    deps.out(deps.webarena(["report", "--output-dir", out]));
    if (process.env.WEBHAND_SCREENSHOTS === "1") deps.out(deps.webarena(["html", "--output-dir", out]));
    const ended = rows.filter((row) => row.end_reason === "run_end").length;
    deps.out(`RUNS ${ended}/${rows.length} reached run_end`);
  } else {
    const passed = rows.filter((row) => row.verified === true).length;
    deps.out(`VERIFIED ${passed}/${rows.length} (${Math.round((100 * passed) / rows.length)}%)`);
  }
  const total = (key: string) => rows.reduce((sum, row) => sum + (row.tokens?.[key] ?? 0), 0);
  deps.out(`TOKENS ${adapter.tokenKeys.map((key) => `${key}=${total(key)}`).join(" ")}`);
  const missing = rows.filter((row) => !row.tokens).length;
  if (missing > 0) deps.out(`TOKENS missing for ${missing} run(s)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await batch(process.argv.slice(2));
}
