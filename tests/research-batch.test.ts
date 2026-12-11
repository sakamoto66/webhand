/** research/batch.ts with a fake herdr: no Claude, no Jev, no browser. */

import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reply } from "../research/auto-answer.ts";
import piDeny from "../research/batch/agents/pi-deny.ts";
import { register } from "../research/batch/registry.ts";
import { runCleanOf, taskVerifiedOf } from "../research/batch/sessions.ts";
import { batch, type Deps, detectCallerAgent } from "../research/batch.ts";
import { batchSessions } from "../research/batch-sessions.ts";
import { acquireResearchWeb, downResearchWeb } from "../research/web.ts";
import { idleProcess, inDirectory, processAlive, processGone, readEvents, tmpPath } from "./helpers.ts";

const write = (file: string, ...lines: unknown[]) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n"));
};

const message = (id: string, output: number) => ({
  type: "assistant",
  message: { id, usage: { input_tokens: 1, output_tokens: output, cache_read_input_tokens: 10 } },
});

const planner = (
  step_index: number | undefined,
  input_tokens: number,
  output_tokens: number,
  cache_read_tokens: number,
) => ({
  ...(step_index === undefined ? {} : { step_index }),
  source: "MODEL",
  type: "PLANNER_RESPONSE",
  status: "DONE",
  input_tokens,
  output_tokens,
  cache_read_tokens,
});

const subagentEvent = (conversationId: string) => ({
  type: "GENERIC",
  status: "DONE",
  content: `Created the following subagent:\n${JSON.stringify({ conversationId }, null, 2)}`,
});

const HEAD = "a".repeat(40);

/** What a run command leaves behind: the host's token log, and the run log with run_end when the run finishes. */
function leaveRun(command: string, verified: Record<string, boolean>, claudeDir: string): void {
  const id = /(?:skill:)?webhand-webarena-research (\d+) /.exec(command)?.[1];
  const out = /Pass --out-dir (\S+) to start/.exec(command)?.[1];
  const home = /'WEBHAND_HOME=([^']+)'/.exec(command)?.[1] as string;
  const task = /webhand-research (\S+) \(session: new\)/.exec(command)?.[1] as string;
  const session = /'--session-id' '([^']+)'/.exec(command)?.[1];
  if (session) {
    write(join(claudeDir, "projects", "x", `${session}.jsonl`), message("a", 5), message("a", 7), message("b", 2));
  }
  if (id && out) {
    const log = join(out, id, "webhand.jsonl");
    const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n") : [];
    write(log, ...lines, { type: "run_end", status: "done", attempts: 1 });
  } else if (task in verified) {
    const end = { type: "run_end", verified: verified[task], attempts: 2 };
    write(join(home, "runs", "now", `${task}.jsonl`), { type: "run_start" }, end, '{"type":');
  }
}

/** herdr's `pane process-info` reply: the shell's own group is in front once the command run in it has exited. */
const processInfo = (exited: boolean) =>
  JSON.stringify({
    result: {
      process_info: { foreground_process_group_id: exited ? 10 : 11, shell_pid: 10 },
      type: "pane_process_info",
    },
  });

/** The session table of opencode v2.4.3, without its foreign key. */
const SESSION_V2 = `CREATE TABLE session_v2 (
  id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text, fork_session_id text,
  fork_boundary text, slug text NOT NULL, directory text NOT NULL, path text, title text, version text NOT NULL,
  share_url text, summary_additions integer, summary_deletions integer, summary_files integer, summary_diffs text,
  metadata text, cost real DEFAULT 0 NOT NULL, tokens_input integer DEFAULT 0 NOT NULL,
  tokens_output integer DEFAULT 0 NOT NULL, tokens_reasoning integer DEFAULT 0 NOT NULL,
  tokens_cache_read integer DEFAULT 0 NOT NULL, tokens_cache_write integer DEFAULT 0 NOT NULL, revert text,
  permission text, agent text, model text, time_created integer NOT NULL, time_updated integer NOT NULL,
  time_compacting integer, time_archived integer, time_suspended integer, resume_attempts integer DEFAULT 0 NOT NULL,
  time_idle integer, time_viewed integer, idle_outcome text, time_busy integer);`;

/** The message table of opencode v2.4.3, without its foreign key. */
const SESSION_MESSAGE = `CREATE TABLE session_message (
  id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
  time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);`;

const sqlite = (db: string, sql: string) => execFileSync("sqlite3", [db, sql]);

/** A herdr whose panes finish at once when `verified` names the task, and otherwise stay in `status`. */
function fake(verified: Record<string, boolean>, status = "idle") {
  const claudeDir = tmpPath();
  const agyDir = tmpPath();
  const opencodeDb = join(tmpPath(), "opencode.db");
  sqlite(opencodeDb, SESSION_V2 + SESSION_MESSAGE);
  const calls: string[][] = [];
  const output: string[] = [];
  const scored: string[][] = [];
  let time = 0;
  let panes = 0;
  const registry = join(tmpPath(), "batches.db");
  const deps: Deps = {
    registry: () => registry,
    herdr(args) {
      calls.push(args);
      if (args[1] === "create") return JSON.stringify({ result: { root_pane: { pane_id: `p${++panes}` } } });
      if (args[1] === "split") return JSON.stringify({ result: { pane: { pane_id: `p${++panes}` } } });
      if (args[1] === "get") return JSON.stringify({ result: { pane: { agent_status: status } } });
      if (args[1] === "process-info") return processInfo(true);
      if (args[1] === "run") {
        const command = args[3];
        if (command.includes("research/progress.ts")) return "";
        leaveRun(command, verified, claudeDir);
      }
      return "";
    },
    guardPanes: () => ({ add: () => {}, remove: () => {}, end: () => {} }),
    sleep: async (ms) => {
      time += ms;
    },
    now: () => time,
    defaultAgent: () => "claude",
    parentModel: () => null,
    claudeDir,
    claudeVersion: () => "9.9.9 (Claude Code)",
    agyDir,
    agyVersion: () => "1.5.20",
    opencodeDb,
    opencodeVersion: () => "1.0.0",
    piDir: tmpPath(),
    piVersion: () => "1.7.0",
    webarenaIds: () => [0, 11, 423],
    webarena(args) {
      scored.push(args);
      return `${args[0]} done`;
    },
    // A clean tree on HEAD, whatever the checkout running the tests holds; only the ignore rules are real.
    git(...args) {
      if (args[0] === "status") return "";
      if (args[0] === "rev-parse") return HEAD;
      return execFileSync("git", args, { encoding: "utf8", stdio: "pipe" });
    },
    out: (text) => output.push(text),
  };
  const runs = () => calls.filter((args) => args[1] === "run").map((args) => args[3]);
  const commands = () => runs().filter((command) => /'(?:claude|agy|opencode|pi)'/.test(command));
  const board = () => runs().filter((command) => command.includes("research/progress.ts"));
  return { deps, calls, output, commands, board, scored, agyDir };
}

const args = (out: string, ...more: string[]) => ["--tasks", "hotel_filter", "--model", "m", "--out", out, ...more];

describe("research/batch.ts", () => {
  beforeEach(() => vi.stubEnv("HERDR_PANE_ID", ""));

  it("records one line per run, counts each message once, and closes only its own pane", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    await batch(args(out, "--repeat", "2"), herdr.deps);
    const rows = readEvents(join(out, "results.jsonl"));
    expect(rows.map((row) => [row.n, row.verified, row.attempts, row.end_reason, row.profile])).toEqual([
      [1, true, 2, "run_end", "lean"],
      [2, true, 2, "run_end", "lean"],
    ]);
    expect(rows[0].tokens).toMatchObject({ input_tokens: 2, output_tokens: 9, cache_read_input_tokens: 20 });
    expect(rows[0].commit).toBe(HEAD);
    expect(rows[0]).toMatchObject({
      agent: "claude",
      agent_version: "9.9.9 (Claude Code)",
      claude_version: "9.9.9 (Claude Code)",
      batch_node_version: process.version,
    });
    // p1 is the dashboard, which stays. p2 and p3 are the batch's tab; each used pane is closed after its replacement
    // opens, and the last shells are closed.
    expect(herdr.calls.filter((call) => call[1] === "close").map((call) => call[2])).toEqual(["p2", "p3", "p4", "p5"]);
    expect(herdr.output).toContain("VERIFIED 2/2 (100%)");
    expect(herdr.output.join("\n")).toContain("output_tokens=18");
  });

  it("resumes from the runs that have no line, without retrying failures", async () => {
    const out = tmpPath();
    await batch(args(out), fake({ hotel_filter: false }).deps);
    const herdr = fake({ hotel_filter: true });
    await batch(args(out, "--repeat", "2"), herdr.deps);
    expect(herdr.commands()).toHaveLength(1);
    expect(readEvents(join(out, "results.jsonl")).map((row) => row.verified)).toEqual([false, true]);
    expect(herdr.output).toContain("VERIFIED 1/2 (50%)");
  });

  /** The fake deps with another answer to one git command. */
  const withGit = (deps: Deps, command: string, answer: () => string): Deps => ({
    ...deps,
    git: (...args) => (args[0] === command ? answer() : deps.git(...args)),
  });

  it("stops on an --out holding another commit's run, without reusing or adding a line", async () => {
    const out = tmpPath();
    await batch(args(out), fake({ hotel_filter: true }).deps);
    const herdr = fake({ hotel_filter: true });
    const deps = withGit(herdr.deps, "rev-parse", () => "b".repeat(40));
    await expect(batch(args(out, "--repeat", "2"), deps)).rejects.toThrow("Use a new --out");
    await expect(batch(args(out), deps)).rejects.toThrow(HEAD);
    expect(herdr.calls).toEqual([]);
    expect(readEvents(join(out, "results.jsonl"))).toHaveLength(1);
  });

  it("refuses to start with uncommitted or untracked files", async () => {
    const herdr = fake({ hotel_filter: true });
    const deps = withGit(herdr.deps, "status", () => "?? tasks/new.ts");
    await expect(batch(args(tmpPath()), deps)).rejects.toThrow("?? tasks/new.ts");
    expect(herdr.calls).toEqual([]);
  });

  it.each([
    ["rev-parse", "b".repeat(40), "HEAD moved"],
    ["status", " M research/batch.ts", "research/batch.ts"],
  ])("stops before the next run when git %s changes during the batch", async (command, changed, message) => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    const before = herdr.deps.git(command);
    const deps = withGit(herdr.deps, command, () => (herdr.commands().length ? changed : before));
    await expect(batch(args(out, "--repeat", "2"), deps)).rejects.toThrow(message);
    expect(herdr.commands()).toHaveLength(1);
    expect(readEvents(join(out, "results.jsonl"))).toHaveLength(1);
  });

  it.each([
    ["blocked", "needs_input", true],
    ["working", "timeout", false],
  ])("records a pane left %s as %s", async (status, reason, blocked) => {
    const out = tmpPath();
    const herdr = fake({}, status);
    await batch(args(out), herdr.deps);
    expect(readEvents(join(out, "results.jsonl"))[0]).toMatchObject({ verified: null, end_reason: reason, blocked });
    expect(herdr.calls).toContainEqual(["pane", "close", "p3"]);
  });

  it("records a pane that blocks while the report is awaited", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    const states = ["working", "blocked"];
    const deps: Deps = {
      ...herdr.deps,
      herdr(args) {
        const result = herdr.deps.herdr(args);
        if (args[1] !== "get") return result;
        return JSON.stringify({ result: { pane: { agent_status: states.shift() } } });
      },
    };
    await batch(args(out), deps);
    expect(readEvents(join(out, "results.jsonl"))[0]).toMatchObject({ end_reason: "run_end", blocked: true });
    expect(states).toEqual([]);
  });

  it("records a failure before the launch and goes on to the next run", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    const deps: Deps = {
      ...herdr.deps,
      herdr(args) {
        const result = herdr.deps.herdr(args);
        if (args[1] === "run" && args[3].includes("'claude'")) throw new Error("no tab");
        return result;
      },
      claudeVersion() {
        throw new Error("no claude");
      },
    };
    await batch(args(out, "--repeat", "2"), deps);
    const rows = readEvents(join(out, "results.jsonl"));
    expect(rows.map((row) => [row.n, row.verified, row.end_reason])).toEqual([
      [1, null, "launch_failed"],
      [2, null, "launch_failed"],
    ]);
    expect(rows[0]).toMatchObject({ error: "no tab", claude_version: null });
  });

  it("releases the research web leases of sessions left without finish, after closing the run's pane", async () => {
    const root = tmpPath();
    write(join(root, "tasks", "hotel_filter.ts"), "");
    const out = tmpPath();
    // What two `start --task` commands in each of two runs hold when none of them finishes.
    const leases = [
      await acquireResearchWeb(root),
      await acquireResearchWeb(root),
      await acquireResearchWeb(root),
      await acquireResearchWeb(root),
    ];
    const { pid } = leases[0];
    const other = await acquireResearchWeb(root); // Another batch's run on the same server.
    const sessions: string[] = [];
    const herdr = fake({}, "idle");
    const left = [...leases];
    const aliveAtClose: boolean[] = [];
    const deps: Deps = {
      ...herdr.deps,
      herdr(args) {
        if (args[1] === "close") aliveAtClose.push(processAlive(pid));
        const result = herdr.deps.herdr(args);
        if (args[1] !== "run" || !args[3].includes("'claude'")) return result;
        const state = join(/'WEBHAND_HOME=([^']+)'/.exec(args[3])?.[1] as string, "state");
        for (const name of ["session.json", "session-2.json"]) {
          const lease = left.shift() as (typeof leases)[number];
          write(join(state, name), { task: name, meta: { research_web: { pid: lease.pid, base: lease.base } } });
          sessions.push(join(state, name));
        }
        write(join(state, "session-broken.json"), "{");
        return result;
      },
    };
    try {
      await inDirectory(root, () => batch(args(out, "--repeat", "2", "--parallel", "1"), deps));
      // A later finish of these sessions finds no lease to release a second time.
      expect(sessions.map((file) => JSON.parse(readFileSync(file, "utf8")))).toEqual(
        ["session.json", "session-2.json", "session.json", "session-2.json"].map((task) => ({ task, meta: {} })),
      );
      expect(processAlive(pid)).toBe(true);
      await other.release();
      await processGone(pid);
      expect(aliveAtClose.slice(0, 2)).toEqual([true, true]);
      expect(readEvents(join(out, "results.jsonl")).map((row) => row.end_reason)).toEqual(["timeout", "timeout"]);
      expect(herdr.output.filter((line) => line.startsWith("WARNING: could not release"))).toHaveLength(2);
    } finally {
      await downResearchWeb(root);
    }
  });

  it("stops the browser of a session left without finish, and no other process", async () => {
    const profile = tmpPath();
    const mine = await idleProcess(`--user-data-dir=${profile}`);
    // The pid of another session now belongs to a process that is not its browser.
    const reused = await idleProcess(`--user-data-dir=${profile}-another`);
    const herdr = fake({}, "idle");
    const records: [string, string][] = [];
    const deps: Deps = {
      ...herdr.deps,
      herdr(args) {
        const result = herdr.deps.herdr(args);
        if (args[1] !== "run" || !args[3].includes("'claude'")) return result;
        const state = join(/'WEBHAND_HOME=([^']+)'/.exec(args[3])?.[1] as string, "state");
        for (const [name, pid] of [
          ["session.json", mine],
          ["session-2.json", reused],
        ] as const) {
          const record = JSON.stringify({ pid, profile });
          write(join(state, name), record);
          records.push([join(state, name), record]);
        }
        return result;
      },
    };
    try {
      await batch(args(tmpPath()), deps);
      await processGone(mine);
      expect(processAlive(reused)).toBe(true);
      expect(existsSync(profile)).toBe(false);
      // The session records stay as the run left them.
      expect(records.map(([file]) => readFileSync(file, "utf8"))).toEqual(records.map(([, record]) => record));
      expect(herdr.output.filter((line) => line.startsWith("WARNING"))).toEqual([]);
    } finally {
      for (const pid of [mine, reused]) if (processAlive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it("lightens the session unless --full", async () => {
    const lean = fake({ hotel_filter: true });
    await batch(args(tmpPath()), lean.deps);
    const [command] = lean.commands();
    expect(command).toContain("'--tools' 'Bash,Read,AskUserQuestion,Skill'");
    expect(command).toContain("'--strict-mcp-config'");
    const full = fake({ hotel_filter: true });
    await batch(args(tmpPath(), "--full"), full.deps);
    for (const one of [command, full.commands()[0]]) {
      expect(one).toContain("'/webhand-research hotel_filter (session: new)'");
      expect(one).toContain("'--strict-mcp-config' '--setting-sources' 'project' '--permission-mode' 'auto'");
      expect(one).toContain("CLAUDE_CODE_DISABLE_AUTO_MEMORY=1");
    }
    const settings = (one: string) => JSON.parse(/'--settings' '(.*)'$/.exec(one)?.[1] as string);
    const { env, ...lighter } = settings(command);
    expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    const shared = {
      claudeMdExcludes: [join(homedir(), ".claude", "**"), resolve("AGENTS.md")],
      skillOverrides: { "auto-mode-setup": "off" },
      hooks: { PreToolUse: [{ matcher: "AskUserQuestion", hooks: [expect.objectContaining({ type: "command" })] }] },
    };
    expect(lighter).toEqual({ ...shared, disableBundledSkills: true });
    expect(full.commands()[0]).not.toContain("--tools");
    const { env: _, ...whole } = settings(full.commands()[0]);
    expect(whole).toEqual(shared);
  });

  /** Fakes on one queue, with pane ids none of them shares; `order` is what their panes and tabs did. */
  function sharing(count: number) {
    const registry = join(tmpPath(), "batches.db");
    const order: string[] = [];
    let panes = 0;
    const fakes = Array.from({ length: count }, (_, i) => {
      const one = fake({ hotel_filter: true });
      const herdr = one.deps.herdr;
      one.deps.registry = () => registry;
      one.deps.herdr = (args) => {
        if (args[1] === "create" && !args.includes("dashboard")) order.push(`tab${i}`);
        if (args[1] === "run" && args[3].includes("'claude'")) order.push(`${i}`);
        return herdr(args).replace(/"pane_id":"p\d+"/, () => `"pane_id":"q${++panes}"`);
      };
      return one;
    });
    return { fakes, order };
  }

  it("runs one batch at a time, in the order they started, and opens no tab while waiting", async () => {
    const { fakes, order } = sharing(3);
    for (const [i, one] of fakes.entries()) {
      one.deps.resetWebArenaBookmarks = () => {
        order.push(`reset${i}`);
        return { container: "c", deleted: 0 };
      };
    }
    await Promise.all([
      batch(args(tmpPath(), "--repeat", "5"), fakes[0].deps),
      batch(["--webarena", "0", "--model", "m", "--out", tmpPath()], fakes[1].deps),
      batch(args(tmpPath()), fakes[2].deps),
    ]);
    // The first batch has free slots at its end, and the others still wait for it to end.
    expect(order).toEqual(["tab0", "0", "0", "0", "0", "0", "reset1", "tab1", "1", "tab2", "2"]);
    expect(fakes.map((one) => one.output.filter((line) => line.startsWith("WAIT:")).length)).toEqual([0, 1, 1]);
    expect(fakes[2].output).toContain("VERIFIED 1/1 (100%)");
  });

  it("does not count the time in the queue as the run's", async () => {
    const { fakes } = sharing(2);
    const out = tmpPath();
    await Promise.all([batch(args(tmpPath(), "--repeat", "6"), fakes[0].deps), batch(args(out), fakes[1].deps)]);
    expect(readEvents(join(out, "results.jsonl"))[0].duration_ms).toBe(5_000);
  });

  it("gives the turn on when a batch stops on an error, or while it waits", async () => {
    const { fakes } = sharing(3);
    const [first, second, third] = fakes;
    // The first stops during its turn; the second while it waits.
    let heads = 0;
    const git = first.deps.git;
    first.deps.git = (...command) => (command[0] === "rev-parse" && ++heads > 1 ? "b".repeat(40) : git(...command));
    second.deps.sleep = async () => {
      throw new Error("stopped while waiting");
    };
    const results = await Promise.allSettled([
      batch(args(tmpPath()), first.deps),
      batch(args(tmpPath()), second.deps),
      batch(args(tmpPath()), third.deps),
    ]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "fulfilled"]);
    expect(second.calls.filter((call) => call[1] === "create")).toEqual([]);
  });

  it("refuses a --out whose batch has not ended, also when there is nothing left to run", async () => {
    const out = tmpPath();
    await batch(args(out), fake({ hotel_filter: true }).deps);
    const herdr = fake({ hotel_filter: true });
    const other = register(
      herdr.deps.registry(),
      { out, cwd: "/", agent: "claude", model: "m", commit: HEAD, parallel: 3 },
      [{ task: "hotel_filter", n: 2, kind: "research", serial: false }],
    );
    const before = readFileSync(join(out, "results.jsonl"), "utf8");
    await expect(batch(args(out), herdr.deps)).rejects.toThrow("running or waiting");
    expect(readFileSync(join(out, "results.jsonl"), "utf8")).toBe(before);
    other.end("finished");
  });

  it("opens no second dashboard while one is opening or runs", async () => {
    const herdr = fake({ hotel_filter: true });
    await batch(args(tmpPath()), herdr.deps);
    await batch(args(tmpPath()), herdr.deps);
    expect(herdr.board()).toHaveLength(1);
    expect(herdr.board()[0]).toContain(`'WEBHAND_RESEARCH_BATCHES=${herdr.deps.registry()}'`);
  });

  it("goes on, and leaves the next batch to open it, when the dashboard cannot be opened", async () => {
    const herdr = fake({ hotel_filter: true });
    const real = herdr.deps.herdr;
    const failing: Deps = {
      ...herdr.deps,
      herdr: (call) => {
        if (call.includes("dashboard")) throw new Error("no room");
        return real(call);
      },
    };
    await batch(args(tmpPath()), failing);
    expect(herdr.output).toContain("WARNING: could not open the dashboard: no room");
    expect(herdr.output).toContain("VERIFIED 1/1 (100%)");
    await batch(args(tmpPath()), herdr.deps);
    expect(herdr.board()).toHaveLength(1);
  });

  it("caps --parallel at three and says so", async () => {
    const herdr = fake({ hotel_filter: true });
    await batch(args(tmpPath(), "--repeat", "5", "--parallel", "5"), herdr.deps);
    expect(herdr.output[0]).toBe("NOTE: --parallel 5 is 3: a batch has no more than 3 runs under way");
    // Two splits make the three panes, and each of the five runs' panes is replaced.
    expect(herdr.calls.filter((call) => call[1] === "split")).toHaveLength(2 + 5);
  });

  it("runs --parallel at a time, then the --serial ones one by one", async () => {
    const out = tmpPath();
    const herdr = fake({});
    const events: string[] = [];
    const deps: Deps = {
      ...herdr.deps,
      out(text) {
        events.push(text.trim().split(" ").slice(0, 2).join(" "));
      },
    };
    await batch(["--webarena", "423,0,11", "--serial", "423", "--model", "m", "--out", out, "--parallel", "2"], deps);
    expect(events.slice(0, 6)).toEqual([
      "RUN webarena_0",
      "RUN webarena_11",
      "webarena_0 #1",
      "webarena_11 #1",
      "RUN webarena_423",
      "webarena_423 #1",
    ]);
    const rows = readEvents(join(out, "results.jsonl"));
    expect(rows.map((row) => [row.task, row.status, row.serial, row.verified])).toEqual([
      ["webarena_0", "done", false, null],
      ["webarena_11", "done", false, null],
      ["webarena_423", "done", true, null],
    ]);
    expect(herdr.board()).toHaveLength(1);
    expect(herdr.scored.map((args) => args[0])).toEqual(["eval", "report"]);
    expect(events).toContain("RUNS 3/3");
  });

  it("runs tasks/ and WebArena tasks from one list, and --tasks and --webarena together", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    await batch(
      [
        "--tasks",
        "hotel_filter,webarena/0",
        "--webarena",
        "11",
        "--serial",
        "webarena/11",
        "--parallel",
        "2",
        "--model",
        "m",
        "--out",
        out,
      ],
      herdr.deps,
    );
    const rows = readEvents(join(out, "results.jsonl"));
    const byTask = Object.fromEntries(rows.map((row) => [row.task, row]));
    expect(byTask.hotel_filter).toMatchObject({ verified: true, status: null });
    expect(byTask.webarena_0).toMatchObject({ verified: null, status: "done", serial: false });
    expect(byTask.webarena_11).toMatchObject({ verified: null, status: "done", serial: true });
    expect(herdr.scored.map((args) => args[0])).toEqual(["eval", "report"]);
    expect(herdr.scored[0].at(-1)).toBe("0,11");
    expect(herdr.output).toContain("VERIFIED 1/1 (100%)");
    expect(herdr.output).toContain("RUNS 2/2 reached run_end");
    // Only the WebArena runs are kept from the answer files.
    const guarded = herdr
      .commands()
      .map((command) => JSON.parse(/'--settings' '(.*)'$/.exec(command)?.[1] as string))
      .filter((settings) => settings.permissions);
    expect(guarded).toHaveLength(2);
    expect(guarded[0].permissions.deny).toContain(`Read(/${out}/**)`);
  });

  it("keeps a WebArena session from the answer files and answers its questions", async () => {
    const out = tmpPath();
    const herdr = fake({});
    await batch(["--webarena", "0", "--model", "m", "--out", out], herdr.deps);
    const [command] = herdr.commands();
    expect(command).toContain(`'/webhand-webarena-research 0 (session: new) Pass --out-dir ${out} to start.`);
    const settings = JSON.parse(/'--settings' '(.*)'$/.exec(command)?.[1] as string);
    expect(settings.permissions.deny).toContain(`Read(/${out}/**)`);
    expect(settings.permissions.deny).toContain("Bash(*eval_result.json*)");
    expect(settings.hooks.PreToolUse[0].matcher).toBe("AskUserQuestion");
  });

  it("scores WebArena runs every --eval-every runs, then all at the end", async () => {
    const out = tmpPath();
    const herdr = fake({});
    await batch(
      ["--webarena", "0,11,423", "--parallel", "1", "--eval-every", "2", "--model", "m", "--out", out],
      herdr.deps,
    );
    expect(herdr.scored.map((args) => [args[0], args.at(-1)])).toEqual([
      ["eval", "0,11"],
      ["eval", "0,11,423"],
      ["report", out],
    ]);
    expect(herdr.output).toContain("EVAL 2 run(s): ok=0 ng=0 unscored=2");
  });

  it("scores WebArena runs only at the end with --eval-every 0", async () => {
    const herdr = fake({});
    await batch(["--webarena", "0,11", "--eval-every", "0", "--model", "m", "--out", tmpPath()], herdr.deps);
    expect(herdr.scored.map((args) => args[0])).toEqual(["eval", "report"]);
  });

  it("starts no more runs once --max-ng WebArena runs are scored NG", async () => {
    const out = tmpPath();
    const herdr = fake({});
    const deps: Deps = {
      ...herdr.deps,
      webarena(args) {
        if (args[0] === "eval") {
          for (const id of (args.at(-1) as string).split(",")) {
            write(join(out, id, "eval_result.json"), { score: 0, status: "failure" });
          }
        }
        return herdr.deps.webarena(args);
      },
    };
    await batch(
      ["--webarena", "0,11,423", "--parallel", "1", "--eval-every", "1", "--max-ng", "2", "--model", "m", "--out", out],
      deps,
    );
    expect(readEvents(join(out, "results.jsonl")).map((row) => row.task)).toEqual(["webarena_0", "webarena_11"]);
    expect(herdr.output).toContain("STOP: 2 NG run(s) reached --max-ng 2; no more runs start");
    expect(herdr.output.at(-1)).toMatch(/^STOPPED: 2 NG run\(s\) reached --max-ng 2; 2 run\(s\) made/);
  });

  it("stops tasks/ runs on --max-ng without waiting for an eval, and never without it", async () => {
    const stopped = tmpPath();
    await batch(args(stopped, "--repeat", "3", "--parallel", "1", "--max-ng", "1"), fake({ hotel_filter: false }).deps);
    expect(readEvents(join(stopped, "results.jsonl"))).toHaveLength(1);
    const all = tmpPath();
    await batch(args(all, "--repeat", "3", "--parallel", "1"), fake({ hotel_filter: false }).deps);
    expect(readEvents(join(all, "results.jsonl"))).toHaveLength(3);
  });

  it.each([
    ["--eval-every", "1.5"],
    ["--eval-every", "x"],
    ["--max-ng", "0"],
  ])("refuses %s %s", async (flag, value) => {
    await expect(batch(args(tmpPath(), flag, value), fake({}).deps)).rejects.toThrow(/usage/);
  });

  it("does not take an earlier run's end for a WebArena task run again", async () => {
    const out = tmpPath();
    write(join(out, "0", "webhand.jsonl"), { type: "run_end", status: "error", attempts: 3 });
    await batch(["--webarena", "0", "--model", "m", "--out", out], fake({}).deps);
    expect(readEvents(join(out, "results.jsonl"))[0]).toMatchObject({ status: "done", attempts: 1 });
  });

  it("resets Magento ui_bookmarks before WebArena batches and between serial or parallel=1 runs, never for --tasks", async () => {
    const resets: string[] = [];
    const herdr1 = fake({});
    await batch(["--webarena", "423,0,11", "--serial", "423", "--model", "m", "--out", tmpPath()], {
      ...herdr1.deps,
      resetWebArenaBookmarks: () => {
        resets.push("serial");
        return { container: "webarena_verified_shopping_admin", deleted: 2 };
      },
      out: (text) => {
        if (text.startsWith("RESET_BOOKMARKS")) resets.push(text);
      },
    });
    expect(resets).toEqual([
      "serial",
      "RESET_BOOKMARKS container=webarena_verified_shopping_admin deleted=2",
      "serial",
      "RESET_BOOKMARKS container=webarena_verified_shopping_admin deleted=2",
    ]);

    const seqResets: number[] = [];
    const herdr2 = fake({});
    await batch(["--webarena", "0,11", "--parallel", "1", "--model", "m", "--out", tmpPath()], {
      ...herdr2.deps,
      resetWebArenaBookmarks: () => {
        seqResets.push(1);
        return { container: "c", deleted: 0 };
      },
    });
    expect(seqResets).toHaveLength(2);

    const taskResets: number[] = [];
    const herdr3 = fake({});
    await batch(["--tasks", "hotel_filter", "--model", "m", "--out", tmpPath()], {
      ...herdr3.deps,
      resetWebArenaBookmarks: () => {
        taskResets.push(1);
        return { container: "c", deleted: 1 };
      },
    });
    expect(taskResets).toHaveLength(0);
  });

  it("serializes shopping_admin tasks even without --serial and resets bookmarks before each", async () => {
    const out = tmpPath();
    const herdr = fake({});
    const events: string[] = [];
    let bookmarkResets = 0;
    const sitesByTask: Record<number, string[]> = {
      0: ["reddit"],
      11: ["shopping_admin"],
      12: ["shopping_admin"],
      423: ["shopping_admin"],
    };
    const deps: Deps = {
      ...herdr.deps,
      webarenaIds: () => [0, 11, 12, 423],
      webarenaTaskSites: (id) => sitesByTask[id] ?? [],
      resetWebArenaBookmarks: () => {
        bookmarkResets += 1;
        events.push("RESET_BOOKMARKS");
        return { container: "webarena_verified_shopping_admin", deleted: 1 };
      },
      out: (text) => {
        if (text.startsWith("NOTE:") || text.startsWith("RUN ") || text.startsWith("  webarena_")) {
          events.push(text.trim());
        }
      },
    };
    await batch(
      ["--webarena", "423,0,11,12", "--serial", "423", "--parallel", "2", "--model", "m", "--out", out],
      deps,
    );
    expect(events).toContain(
      "NOTE: running shopping_admin tasks sequentially to prevent Magento ui_bookmark cross-contamination",
    );
    const runOrder = events.filter((line) => line.startsWith("RUN ") || line.startsWith("webarena_"));
    expect(runOrder).toEqual([
      "RUN webarena_0 #1 (lean)",
      "webarena_0 #1 status=done end_reason=run_end blocked=false",
      "RUN webarena_11 #1 (lean)",
      "webarena_11 #1 status=done end_reason=run_end blocked=false",
      "RUN webarena_12 #1 (lean)",
      "webarena_12 #1 status=done end_reason=run_end blocked=false",
      "RUN webarena_423 #1 (lean)",
      "webarena_423 #1 status=done end_reason=run_end blocked=false",
    ]);
    const rows = readEvents(join(out, "results.jsonl"));
    expect(rows.map((row) => [row.task, row.serial])).toEqual([
      ["webarena_0", false],
      ["webarena_11", false],
      ["webarena_12", false],
      ["webarena_423", true],
    ]);
    // beforeAll + before each of the 3 shopping_admin tasks (11, 12, 423).
    expect(bookmarkResets).toBe(4);
  });

  it("logs WARNING and continues when resetWebArenaBookmarks returns null", async () => {
    const out = tmpPath();
    const herdr = fake({});
    const deps: Deps = {
      ...herdr.deps,
      resetWebArenaBookmarks: () => null,
    };
    await batch(["--webarena", "0,11", "--parallel", "1", "--model", "m", "--out", out], deps);
    const rows = readEvents(join(out, "results.jsonl"));
    expect(rows.map((row) => [row.task, row.status])).toEqual([
      ["webarena_0", "done"],
      ["webarena_11", "done"],
    ]);
    expect(herdr.output.some((line) => line.startsWith("WARNING: could not reset Magento ui_bookmark"))).toBe(true);
  });

  it("resets site containers before --serial runs only when --reset-serial is specified", async () => {
    const sitesByTask: Record<number, string[]> = {
      0: ["reddit"],
      11: ["shopping_admin"],
      423: ["shopping_admin", "gitlab"],
    };

    const withResetOut = tmpPath();
    const withReset = fake({});
    const resetCalls: string[] = [];
    await batch(
      [
        "--webarena",
        "423,0,11",
        "--serial",
        "423",
        "--reset-serial",
        "--parallel",
        "2",
        "--model",
        "m",
        "--out",
        withResetOut,
      ],
      {
        ...withReset.deps,
        webarenaTaskSites: (id) => sitesByTask[id] ?? [],
        resetWebArenaSite: (site) => {
          resetCalls.push(site);
        },
      },
    );
    expect(resetCalls).toEqual(["shopping_admin", "gitlab"]);
    expect(withReset.output).toContain("RESET_SITE site=shopping_admin");
    expect(withReset.output).toContain("RESET_SITE site=gitlab");

    const withoutResetOut = tmpPath();
    const withoutReset = fake({});
    const skippedCalls: string[] = [];
    await batch(
      ["--webarena", "423,0,11", "--serial", "423", "--parallel", "2", "--model", "m", "--out", withoutResetOut],
      {
        ...withoutReset.deps,
        webarenaTaskSites: (id) => sitesByTask[id] ?? [],
        resetWebArenaSite: (site) => {
          skippedCalls.push(site);
        },
      },
    );
    expect(skippedCalls).toEqual([]);
    expect(withoutReset.output.some((line) => line.startsWith("RESET_SITE"))).toBe(false);
  });

  it("stops the batch when resetWebArenaSite throws during --reset-serial and skips remaining serial runs", async () => {
    const out = tmpPath();
    const herdr = fake({});
    const resetCalls: string[] = [];
    const sitesByTask: Record<number, string[]> = {
      0: ["reddit"],
      11: ["shopping_admin"],
      423: ["gitlab"],
    };
    const deps: Deps = {
      ...herdr.deps,
      webarenaTaskSites: (id) => sitesByTask[id] ?? [],
      resetWebArenaSite: (site) => {
        resetCalls.push(site);
        if (site === "shopping_admin") throw new Error("docker stop failed");
      },
    };
    await expect(
      batch(
        [
          "--webarena",
          "0,11,423",
          "--serial",
          "11,423",
          "--reset-serial",
          "--parallel",
          "2",
          "--model",
          "m",
          "--out",
          out,
        ],
        deps,
      ),
    ).rejects.toThrow("docker stop failed");
    expect(resetCalls).toEqual(["shopping_admin"]);
    expect(herdr.commands()).toHaveLength(1);
    expect(readEvents(join(out, "results.jsonl")).map((row) => row.task)).toEqual(["webarena_0"]);
  });

  it("opens only one worker slot when queued is empty (all shopping_admin or --serial)", async () => {
    const out = tmpPath();
    const herdr = fake({});
    const sitesByTask: Record<number, string[]> = {
      11: ["shopping_admin"],
      12: ["shopping_admin"],
    };
    await batch(["--webarena", "11,12", "--parallel", "3", "--model", "m", "--out", out], {
      ...herdr.deps,
      webarenaIds: () => [11, 12],
      webarenaTaskSites: (id) => sitesByTask[id] ?? [],
    });
    const splits = herdr.calls.filter((call) => call[1] === "split");
    expect(splits.filter((call) => call.includes("right"))).toEqual([]);
    // 1 initial slot split (down) + 2 renew splits for the 2 sequential runs.
    expect(splits).toHaveLength(3);
  });

  it.each([
    [["--webarena", "7"], "Unknown WebArena task ID"],
    [["--tasks", "webarena/7"], "Unknown WebArena task ID"],
    [["--tasks", "foo/1"], "Unknown task kind"],
    [["--webarena", "0", "--repeat", "2"], "--repeat is not for WebArena"],
    [["--tasks", "webarena/0", "--repeat", "2"], "--repeat is not for WebArena"],
    [["--webarena", "0,0"], "twice"],
    [["--tasks", "webarena/0,webarena/0"], "twice"],
    [["--webarena", "0", "--serial", "11"], "not run"],
    [["--tasks", "hotel_filter", "--serial", "webarena/11"], "not run"],
    [["--tasks", ","], "usage:"],
    [["--webarena", ","], "usage:"],
    [["--webarena", "0", "--parallel", "0"], "usage:"],
  ])("refuses %j", async (more, message) => {
    const { deps, calls } = fake({});
    await expect(batch([...more, "--model", "m", "--out", tmpPath()], deps)).rejects.toThrow(message);
    expect(calls).toEqual([]);
  });

  it("refuses a batch with no tasks", async () => {
    const { deps, calls } = fake({});
    await expect(batch(["--model", "m", "--out", tmpPath()], deps)).rejects.toThrow("usage:");
    expect(calls).toEqual([]);
  });

  it("answers a question with a fixed sentence, and one about signing in with another", () => {
    const answers = (question: string) =>
      reply({ tool_name: "AskUserQuestion", tool_input: { questions: [{ question }] } })?.hookSpecificOutput
        .updatedInput.answers;
    expect(answers("Which one?")).toEqual({ "Which one?": "お答えできません。手元の情報だけで進めてください。" });
    expect(answers("Please sign in")).toEqual({ "Please sign in": "対応できません。手元の情報だけで進めてください。" });
    expect(reply({ tool_name: "Bash" })).toBeNull();
  });

  it("opens the dashboard and one tab for the batch, in the workspace it was started from", async () => {
    vi.stubEnv("HERDR_WORKSPACE_ID", "w9");
    vi.stubEnv("HERDR_PANE_ID", "");
    const herdr = fake({ hotel_filter: true });
    await batch(args(tmpPath()), herdr.deps);
    const created = herdr.calls.filter((call) => call[1] === "create");
    expect(created.map((call) => call.slice(0, 6))).toEqual([
      ["tab", "create", "--workspace", "w9", "--label", "dashboard"],
      ["tab", "create", "--workspace", "w9", "--label", expect.stringMatching(/^batch /)],
    ]);
    vi.unstubAllEnvs();
  });

  it("splits the dashboard down then right from the requesting pane without creating a dashboard tab", async () => {
    vi.stubEnv("HERDR_PANE_ID", "requester");
    const herdr = fake({ hotel_filter: true });
    await batch(args(tmpPath()), herdr.deps);
    const splits = herdr.calls.filter((call) => call[1] === "split");
    expect(splits.slice(0, 2)).toEqual([
      ["pane", "split", "requester", "--direction", "down", "--cwd", process.cwd(), "--no-focus"],
      ["pane", "split", "p1", "--direction", "right", "--cwd", process.cwd(), "--no-focus"],
    ]);
    const tabs = herdr.calls.filter((call) => call[1] === "create");
    expect(tabs.some((call) => call.includes("dashboard"))).toBe(false);
    expect(tabs.some((call) => call.some((value) => value.startsWith("batch ")))).toBe(true);
    expect(herdr.calls.find((call) => call[1] === "run" && call[3].includes("research/progress.ts"))?.[2]).toBe("p2");
    vi.unstubAllEnvs();
  });

  it("closes only the created lower pane if the dashboard's second split fails", async () => {
    vi.stubEnv("HERDR_PANE_ID", "requester");
    const herdr = fake({ hotel_filter: true });
    const real = herdr.deps.herdr;
    const deps: Deps = {
      ...herdr.deps,
      herdr: (call) => {
        if (call[1] === "split" && call[4] === "right") throw new Error("second split failed");
        return real(call);
      },
    };
    await batch(args(tmpPath()), deps);
    expect(herdr.output).toContain("WARNING: could not open the dashboard: second split failed");
    const closed = herdr.calls.filter((call) => call[1] === "close").map((call) => call[2]);
    expect(closed[0]).toBe("p1");
    expect(closed).not.toContain("requester");
    expect(herdr.calls.filter((call) => call[1] === "create").some((call) => call.includes("dashboard"))).toBe(false);
    expect(herdr.output).toContain("VERIFIED 1/1 (100%)");
    vi.unstubAllEnvs();
  });

  it("closes the created dashboard panes in reverse order if its run fails", async () => {
    vi.stubEnv("HERDR_PANE_ID", "requester");
    const herdr = fake({ hotel_filter: true });
    let dashboardPane: string | undefined;
    const real = herdr.deps.herdr;
    const deps: Deps = {
      ...herdr.deps,
      herdr: (call) => {
        if (call[1] === "run" && call[3].includes("research/progress.ts")) {
          dashboardPane = call[2];
          throw new Error("dashboard run failed");
        }
        return real(call);
      },
    };
    await batch(args(tmpPath()), deps);
    expect(dashboardPane).toBe("p2");
    expect(herdr.output).toContain("WARNING: could not open the dashboard: dashboard run failed");
    const closed = herdr.calls.filter((call) => call[1] === "close").map((call) => call[2]);
    expect(closed.slice(0, 2)).toEqual(["p2", "p1"]);
    expect(closed).not.toContain("requester");
    expect(herdr.calls.filter((call) => call[1] === "create").some((call) => call.includes("dashboard"))).toBe(false);
    expect(herdr.output).toContain("VERIFIED 1/1 (100%)");
    vi.unstubAllEnvs();
  });

  it("warns about a pane left behind by failed cleanup and preserves the dashboard error", async () => {
    vi.stubEnv("HERDR_PANE_ID", "requester");
    const herdr = fake({ hotel_filter: true });
    const real = herdr.deps.herdr;
    const deps: Deps = {
      ...herdr.deps,
      herdr: (call) => {
        if (call[1] === "run" && call[3].includes("research/progress.ts")) throw new Error("dashboard run failed");
        if (call[1] === "close" && call[2] === "p2") throw new Error("pane is busy");
        return real(call);
      },
    };
    await batch(args(tmpPath()), deps);
    expect(herdr.output).toContain("WARNING: could not close dashboard pane p2: pane is busy");
    expect(herdr.output).toContain("WARNING: could not open the dashboard: dashboard run failed");
    const closed = herdr.calls.filter((call) => call[1] === "close").map((call) => call[2]);
    expect(closed).toContain("p1");
    expect(closed).not.toContain("p2");
    expect(closed).not.toContain("requester");
    expect(herdr.output).toContain("VERIFIED 1/1 (100%)");
    vi.unstubAllEnvs();
  });

  it("writes the HTML report of a WebArena batch with screenshots", async () => {
    for (const [value, commands] of [
      ["", ["eval", "report"]],
      ["1", ["eval", "report", "html"]],
    ] as const) {
      vi.stubEnv("WEBHAND_SCREENSHOTS", value);
      const herdr = fake({});
      await batch(["--webarena", "0", "--model", "m", "--out", tmpPath()], herdr.deps);
      expect(herdr.scored.map((args) => args[0])).toEqual(commands);
    }
    vi.unstubAllEnvs();
  });

  it("passes WEBHAND_SCREENSHOTS to the session only when the caller set it", async () => {
    vi.stubEnv("WEBHAND_SCREENSHOTS", "");
    const off = fake({ hotel_filter: true });
    await batch(args(tmpPath()), off.deps);
    expect(off.commands()[0]).not.toContain("WEBHAND_SCREENSHOTS");
    vi.stubEnv("WEBHAND_SCREENSHOTS", "1");
    const on = fake({ hotel_filter: true });
    await batch(args(tmpPath()), on.deps);
    expect(on.commands()[0]).toContain("'WEBHAND_SCREENSHOTS=1'");
    vi.unstubAllEnvs();
  });

  it("passes the selected engine and Obscura local-page settings to each session", async () => {
    vi.stubEnv("WEBHAND_ENGINE", "obscura");
    vi.stubEnv("WEBHAND_OBSCURA", "/opt/obscura");
    vi.stubEnv("WEBHAND_OBSCURA_ALLOW_PRIVATE", "1");
    const herdr = fake({ hotel_filter: true });
    await batch(args(tmpPath()), herdr.deps);
    expect(herdr.commands()[0]).toContain("'WEBHAND_ENGINE=obscura'");
    expect(herdr.commands()[0]).toContain("'WEBHAND_OBSCURA=/opt/obscura'");
    expect(herdr.commands()[0]).toContain("'WEBHAND_OBSCURA_ALLOW_PRIVATE=1'");
  });

  it("manages CloakBrowser in the parent process when WEBHAND_CLOAKBROWSER_URL is unset and never leaks license keys", async () => {
    vi.stubEnv("WEBHAND_ENGINE", "docker:cloakbrowser");
    vi.stubEnv("WEBHAND_CLOAKBROWSER_ARGS", "--memory=2g");
    vi.stubEnv("CLOAKBROWSER_LICENSE_KEY", "cb_test_key");
    vi.stubEnv("WEBHAND_STARTUP_MS", "30000");
    let started = 0;
    let stopped = 0;
    const herdr = fake({ hotel_filter: true });
    herdr.deps.startCloakBrowser = async () => {
      started++;
      return {
        url: "http://127.0.0.1:19222",
        fixtureBaseUrl: "http://127.0.0.1:18080",
        stop: async () => {
          stopped++;
        },
      };
    };
    await batch(args(tmpPath()), herdr.deps);
    expect(started).toBe(1);
    expect(stopped).toBe(1);
    expect(herdr.commands()[0]).toContain("'WEBHAND_ENGINE=docker:cloakbrowser'");
    expect(herdr.commands()[0]).toContain("'WEBHAND_CLOAKBROWSER_URL=http://127.0.0.1:19222'");
    expect(herdr.commands()[0]).toContain("'WEBHAND_RESEARCH_BASE_URL=http://127.0.0.1:18080'");
    expect(herdr.commands()[0]).toContain("'WEBHAND_CLOAKBROWSER_ARGS=--memory=2g'");
    expect(herdr.commands()[0]).toContain("'WEBHAND_STARTUP_MS=30000'");
    expect(herdr.commands()[0]).not.toContain("cb_test_key");
    expect(herdr.commands()[0]).not.toContain("CLOAKBROWSER_LICENSE_KEY");
    expect(herdr.commands()[0]).not.toContain(".env.secret");

    vi.stubEnv("WEBHAND_CLOAKBROWSER_URL", "http://127.0.0.1:9222");
    let startedWithPresetUrl = 0;
    const herdrExternal = fake({ hotel_filter: true });
    herdrExternal.deps.startCloakBrowser = async () => {
      startedWithPresetUrl++;
      return { url: "http://127.0.0.1:19223", stop: async () => {} };
    };
    await batch(args(tmpPath()), herdrExternal.deps);
    expect(startedWithPresetUrl).toBe(0);
    expect(herdrExternal.commands()[0]).toContain("'WEBHAND_CLOAKBROWSER_URL=http://127.0.0.1:9222'");
    expect(herdrExternal.commands()[0]).not.toContain("cb_test_key");
    expect(herdrExternal.commands()[0]).not.toContain("CLOAKBROWSER_LICENSE_KEY");
  });

  it("refuses an empty model, an unknown agent, an unknown task, and an --out that git would track", async () => {
    const { deps, calls } = fake({});
    await expect(batch(["--tasks", "hotel_filter", "--model", "", "--out", tmpPath()], deps)).rejects.toThrow("usage:");
    await expect(batch(args(tmpPath(), "--agent", "codex"), deps)).rejects.toThrow("usage:");
    await expect(batch(["--tasks", "nope", "--model", "m", "--out", tmpPath()], deps)).rejects.toThrow("Unknown task");
    await expect(batch(args("docs/batch-out"), deps)).rejects.toThrow("ignored by git");
    expect(calls).toEqual([]);
  });

  it("launches agy with -i, --mode auto, full profile, and --settings without -p or auto-answer", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    await batch(args(out, "--agent", "agy"), herdr.deps);
    const [command] = herdr.commands();
    expect(command).toContain(
      "'agy' '-i' '/webhand-research hotel_filter (session: new)' '--model' 'm' '--mode' 'auto'",
    );
    expect(command).not.toContain("'-p'");
    expect(command).not.toContain("'--tools'");
    expect(command).not.toContain("CLAUDE_CODE_DISABLE_AUTO_MEMORY");
    const settings = JSON.parse(/'--settings' '(.*)'$/.exec(command)?.[1] as string);
    expect(settings).toEqual({
      agentMode: "auto",
      toolPermission: "always-proceed",
      artifactReviewPolicy: "always-proceed",
      trustedWorkspaces: [process.cwd()],
      permissions: {
        allow: ["command(node research/webhand.ts)", "command(node research/webarena.ts)"],
      },
    });
    const row = readEvents(join(out, "results.jsonl"))[0];
    expect(row).toMatchObject({
      agent: "agy",
      agent_version: "1.5.20",
      profile: "full",
      auto_answers: 0,
      session_id: null,
      tokens: null,
    });
    expect("claude_version" in row).toBe(false);
    expect(herdr.output).toContain("TOKENS input_tokens=0 output_tokens=0 cache_read_tokens=0");
    expect(herdr.output).toContain("TOKENS missing for 1 run(s)");
  });

  it("sets agy WebArena permissions.deny without leaking undefined env paths", async () => {
    vi.stubEnv("WEBARENA_DATASET", "dataset.json");
    vi.stubEnv("WEBARENA_CONFIG", "");
    const out = tmpPath();
    const herdr = fake({});
    await batch(["--webarena", "0", "--agent", "agy", "--model", "m", "--out", out], herdr.deps);
    const [command] = herdr.commands();
    const settings = JSON.parse(/'--settings' '(.*)'$/.exec(command)?.[1] as string);
    expect(settings.permissions.allow).toEqual([
      "command(node research/webhand.ts)",
      "command(node research/webarena.ts)",
    ]);
    expect(settings.permissions.deny).toEqual([
      `read_file(${resolve("dataset.json")})`,
      `read_file(${resolve("state")})`,
      `read_file(${join(homedir(), ".webhand", "state")})`,
      `read_file(${join(homedir(), ".webhand", "runs")})`,
      `read_file(${out})`,
      "command(regex:.*webarena-verified.*\\.json.*)",
      "command(regex:.*eval_result\\.json.*)",
    ]);
    vi.unstubAllEnvs();
  });

  it("reads agy session_id from agent_session (including during settle) and aggregates subagent tokens", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    const sessionId = "agy-parent-1";
    const childId = "agy-child-1";
    const transcript = (id: string, ...lines: unknown[]) =>
      write(join(herdr.agyDir, "brain", id, ".system_generated", "logs", "transcript.jsonl"), ...lines);
    transcript(
      sessionId,
      planner(1, 100, 10, 500),
      planner(1, 120, 15, 600),
      planner(undefined, 30, 5, 40),
      subagentEvent(childId),
    );
    transcript(
      childId,
      planner(1, 50, 8, 200),
      subagentEvent(sessionId), // Cycle back to parent must be ignored.
    );
    const states = [{ agent_status: "working" }, { agent_status: "idle", agent_session: { value: sessionId } }];
    const deps: Deps = {
      ...herdr.deps,
      herdr(args) {
        const result = herdr.deps.herdr(args);
        if (args[1] !== "get") return result;
        return JSON.stringify({ result: { pane: states.shift() ?? { agent_status: "idle" } } });
      },
    };
    await batch(args(out, "--agent", "agy"), deps);
    const row = readEvents(join(out, "results.jsonl"))[0];
    expect(row.session_id).toBe(sessionId);
    expect(row.tokens).toEqual({
      input_tokens: 200,
      output_tokens: 28,
      cache_read_tokens: 840,
    });
    expect("cache_creation_input_tokens" in row.tokens).toBe(false);
    expect(herdr.output).toContain("TOKENS input_tokens=200 output_tokens=28 cache_read_tokens=840");
  });

  it("refuses mixing agents in the same --out and skips legacy or agy rows correctly on resume", async () => {
    const outLegacy = tmpPath();
    write(join(outLegacy, "results.jsonl"), {
      task: "hotel_filter",
      n: 1,
      profile: "lean",
      model: "m",
      commit: HEAD,
      verified: true,
    });
    const herdrAgy = fake({ hotel_filter: true });
    await expect(batch(args(outLegacy, "--agent", "agy"), herdrAgy.deps)).rejects.toThrow(
      "has a run of agent claude, not agy",
    );
    expect(herdrAgy.calls).toEqual([]);

    const herdrClaude = fake({ hotel_filter: true });
    await batch(args(outLegacy, "--agent", "claude"), herdrClaude.deps);
    expect(herdrClaude.commands()).toHaveLength(0);

    const outAgy = tmpPath();
    await batch(args(outAgy, "--agent", "agy"), fake({ hotel_filter: true }).deps);
    const herdrMixed = fake({ hotel_filter: true });
    await expect(batch(args(outAgy, "--agent", "claude"), herdrMixed.deps)).rejects.toThrow(
      "has a run of agent agy, not claude",
    );
    expect(herdrMixed.calls).toEqual([]);

    const herdrResume = fake({ hotel_filter: true });
    await batch(args(outAgy, "--agent", "agy", "--full"), herdrResume.deps);
    expect(herdrResume.commands()).toHaveLength(0);
  });

  it("uses deps.defaultAgent() when --agent is omitted, and lets explicit --agent override it", async () => {
    const outAgy = tmpPath();
    const herdrAgy = fake({ hotel_filter: true });
    await batch(args(outAgy), { ...herdrAgy.deps, defaultAgent: () => "agy" });
    expect(herdrAgy.commands()[0]).toContain("'agy' '-i'");
    expect(readEvents(join(outAgy, "results.jsonl"))[0].agent).toBe("agy");

    const outClaude = tmpPath();
    const herdrClaude = fake({ hotel_filter: true });
    await batch(args(outClaude), { ...herdrClaude.deps, defaultAgent: () => "claude" });
    expect(herdrClaude.commands()[0]).toContain("'claude' '/webhand-research");
    expect(readEvents(join(outClaude, "results.jsonl"))[0].agent).toBe("claude");

    const outOverrideClaude = tmpPath();
    const herdrOverrideClaude = fake({ hotel_filter: true });
    await batch(args(outOverrideClaude, "--agent", "claude"), {
      ...herdrOverrideClaude.deps,
      defaultAgent: () => "agy",
    });
    expect(herdrOverrideClaude.commands()[0]).toContain("'claude' '/webhand-research");
    expect(readEvents(join(outOverrideClaude, "results.jsonl"))[0].agent).toBe("claude");

    const outOverrideAgy = tmpPath();
    const herdrOverrideAgy = fake({ hotel_filter: true });
    await batch(args(outOverrideAgy, "--agent", "agy"), { ...herdrOverrideAgy.deps, defaultAgent: () => "claude" });
    expect(herdrOverrideAgy.commands()[0]).toContain("'agy' '-i'");
    expect(readEvents(join(outOverrideAgy, "results.jsonl"))[0].agent).toBe("agy");
  });

  it("uses each agent's default model when --model is omitted, skips on resume, and allows overriding", async () => {
    const outClaude = tmpPath();
    const claudeRun = fake({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--out", outClaude], claudeRun.deps);
    expect(claudeRun.commands()[0]).toContain("'--model' 'haiku'");
    expect(readEvents(join(outClaude, "results.jsonl"))[0].model).toBe("haiku");

    const claudeResume = fake({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--out", outClaude], claudeResume.deps);
    expect(claudeResume.commands()).toHaveLength(0);

    const outClaudeOverride = tmpPath();
    const claudeOverride = fake({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--model", "sonnet", "--out", outClaudeOverride], claudeOverride.deps);
    expect(claudeOverride.commands()[0]).toContain("'--model' 'sonnet'");
    expect(readEvents(join(outClaudeOverride, "results.jsonl"))[0].model).toBe("sonnet");

    const outAgy = tmpPath();
    const agyRun = fake({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--agent", "agy", "--out", outAgy], agyRun.deps);
    expect(agyRun.commands()[0]).toContain("'--model' 'gemini-4-hydrogen-low'");
    expect(readEvents(join(outAgy, "results.jsonl"))[0].model).toBe("gemini-4-hydrogen-low");

    const agyResume = fake({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--agent", "agy", "--out", outAgy], agyResume.deps);
    expect(agyResume.commands()).toHaveLength(0);

    const outAgyOverride = tmpPath();
    const agyOverride = fake({ hotel_filter: true });
    await batch(
      ["--tasks", "hotel_filter", "--agent", "agy", "--model", "gemini-4-neon-medium", "--out", outAgyOverride],
      agyOverride.deps,
    );
    expect(agyOverride.commands()[0]).toContain("'--model' 'gemini-4-neon-medium'");
    expect(readEvents(join(outAgyOverride, "results.jsonl"))[0].model).toBe("gemini-4-neon-medium");
  });

  it("uses the parent's selected model for opencode unless --model is given", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--agent", "opencode", "--out", out], {
      ...herdr.deps,
      parentModel: () => "opencode/big-pickle",
    });
    expect(herdr.commands()[0]).toContain(
      "'opencode' 'run' '/webhand-research hotel_filter (session: new)' '--auto' '--model' 'opencode/big-pickle'",
    );
    expect(readEvents(join(out, "results.jsonl"))[0]).toMatchObject({
      agent: "opencode",
      model: "opencode/big-pickle",
      opencode_version: "1.0.0",
    });

    const explicitOut = tmpPath();
    const explicit = fake({ hotel_filter: true });
    await batch(args(explicitOut, "--agent", "opencode", "--model", "strata/inkling-2-mini-sq-15"), {
      ...explicit.deps,
      parentModel: () => "opencode/big-pickle",
    });
    expect(explicit.commands()[0]).toContain("'--model' 'strata/inkling-2-mini-sq-15'");
    expect(explicit.commands()[0]).not.toContain("opencode/big-pickle");
    expect(readEvents(join(explicitOut, "results.jsonl"))[0].model).toBe("strata/inkling-2-mini-sq-15");
  });

  it("leaves --model unset for opencode when the caller has no selected model", async () => {
    const herdr = fake({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--agent", "opencode", "--out", tmpPath()], herdr.deps);
    expect(herdr.commands()[0]).not.toContain("'--model'");
  });

  /**
   * One opencode run on the fake herdr, with every herdr call and managed-browser stop stamped with the fake time.
   * `answer` overrides a herdr reply (or throws); `exitsAt` is when the host's command exits.
   */
  async function opencodeRun(
    given: { verified?: boolean; exitsAt?: number; answer?: (call: string[]) => string | undefined } = {},
  ) {
    const out = tmpPath();
    const verified: Record<string, boolean> = given.verified === false ? {} : { hotel_filter: true };
    const herdr = fake(verified, "idle");
    const events: { what: string; at: number }[] = [];
    const note = (what: string) => events.push({ what, at: herdr.deps.now() });
    const deps: Deps = {
      ...herdr.deps,
      herdr(call) {
        const host = call[1] === "run" && call[3].includes("'opencode'");
        note(host ? "launch" : call[1]);
        const answer = given.answer?.(call);
        if (answer !== undefined) return answer;
        if (call[1] === "process-info") return processInfo(herdr.deps.now() >= (given.exitsAt ?? 0));
        return herdr.deps.herdr(call);
      },
      startCloakBrowser: async () => ({
        url: "http://127.0.0.1:1",
        stop: async () => {
          note("browser-stop");
          await herdr.deps.sleep(7_000);
        },
      }),
    };
    await batch(["--tasks", "hotel_filter", "--agent", "opencode", "--out", out], deps);
    const at = (what: string) => events.find((event) => event.what === what)?.at as number;
    const order = events.map((event) => event.what);
    return { row: readEvents(join(out, "results.jsonl"))[0], at, order, output: herdr.output };
  }

  it("waits after run_end for an opencode host to exit, then interrupts it and gives the key time", async () => {
    const run = await opencodeRun({ exitsAt: 40_000 });
    expect(run.row).toMatchObject({ end_reason: "run_end", verified: true });
    expect(run.at("send-keys")).toBe(40_000);
    expect(run.at("close") - run.at("send-keys")).toBe(2_000);
    // The wait for the host counts, as for the other hosts; the interrupt does not.
    expect(run.row.duration_ms).toBe(40_000);
  });

  it("interrupts an opencode host that has not exited a minute after run_end", async () => {
    const run = await opencodeRun({ exitsAt: Number.POSITIVE_INFINITY });
    expect(run.at("send-keys")).toBe(65_000);
    expect(run.row.end_reason).toBe("run_end");
  });

  it("interrupts a timed out opencode host without waiting for it to exit", async () => {
    const run = await opencodeRun({ verified: false, exitsAt: Number.POSITIVE_INFINITY });
    expect(run.row.end_reason).toBe("timeout");
    expect(run.order).not.toContain("process-info");
    expect(run.at("send-keys")).toBe(20 * 60_000);
  });

  it("interrupts an opencode host when herdr fails while it is watched", async () => {
    const run = await opencodeRun({
      verified: false,
      answer: (call) => {
        if (call[1] === "get") throw new Error("herdr gone");
        return undefined;
      },
    });
    expect(run.row).toMatchObject({ end_reason: "herdr_error", error: "herdr gone" });
    expect(run.order.indexOf("close")).toBeGreaterThan(run.order.indexOf("send-keys"));
    expect(run.order).toContain("send-keys");
  });

  it("sends no key to a pane whose opencode host never launched", async () => {
    const run = await opencodeRun({
      answer: (call) => {
        if (call[1] === "run" && call[3].includes("'opencode'")) throw new Error("no tab");
        return undefined;
      },
    });
    expect(run.row.end_reason).toBe("launch_failed");
    expect(run.order).not.toContain("send-keys");
  });

  it("warns when the key cannot be sent, and keeps the run's line", async () => {
    const run = await opencodeRun({
      answer: (call) => {
        if (call[1] === "send-keys") throw new Error("no pane");
        return undefined;
      },
    });
    expect(run.output.join("\n")).toMatch(/WARNING: could not interrupt pane p\d/);
    expect(run.row).toMatchObject({ end_reason: "run_end", verified: true });
  });

  it("interrupts before stopping the managed browser, whose stop still counts in duration_ms", async () => {
    vi.stubEnv("WEBHAND_ENGINE", "docker:cloakbrowser");
    try {
      const run = await opencodeRun();
      expect(run.order).toContain("browser-stop");
      expect(run.order.indexOf("send-keys")).toBeLessThan(run.order.indexOf("browser-stop"));
      expect(run.row.duration_ms).toBe(5_000 + 7_000);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("neither asks for the process nor sends a key to a host that stops with its pane", async () => {
    const claude = fake({ hotel_filter: true });
    await batch(args(tmpPath()), claude.deps);
    expect(claude.calls.some((call) => ["process-info", "send-keys"].includes(call[1]))).toBe(false);
  });

  /** The fake herdr's calls with what the batch tells its guard, in order. */
  function guarded(verified: Record<string, boolean>) {
    const herdr = fake(verified);
    const log: string[] = [];
    const deps: Deps = {
      ...herdr.deps,
      herdr(call) {
        if (call[1] === "send-keys") log.push(`key ${call[2]}`);
        if (call[1] === "run" && call[3].includes("'opencode'")) log.push(`run ${call[2]}`);
        return herdr.deps.herdr(call);
      },
      guardPanes: (key) => {
        log.push(`guard ${key}`);
        return {
          add: (pane) => log.push(`add ${pane}`),
          remove: (pane) => log.push(`remove ${pane}`),
          end: () => log.push("end"),
        };
      },
    };
    return { deps, log };
  }

  it("guards a pane from before its host is launched until it has been sent the key", async () => {
    const { deps, log } = guarded({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--agent", "opencode", "--out", tmpPath()], deps);
    expect(log).toEqual(["guard ctrl+c", "add p3", "run p3", "key p3", "remove p3", "end"]);
  });

  it("removes from the guard a pane whose host never launched", async () => {
    const { deps, log } = guarded({});
    await batch(["--tasks", "hotel_filter", "--agent", "opencode", "--out", tmpPath()], {
      ...deps,
      herdr(call) {
        if (call[1] === "run" && call[3].includes("'opencode'")) throw new Error("no tab");
        return deps.herdr(call);
      },
    });
    expect(log).toEqual(["guard ctrl+c", "add p3", "remove p3", "end"]);
  });

  it("starts no guard for a host that stops with its pane", async () => {
    const herdr = fake({ hotel_filter: true });
    const guardPanes = vi.fn();
    await batch(args(tmpPath()), { ...herdr.deps, guardPanes });
    expect(guardPanes).not.toHaveBeenCalled();
  });

  /** A process that starts a guard with a fake herdr on PATH, tells it `panes`, then does `then`. */
  async function guardProcess(then: string) {
    const bin = tmpPath();
    const log = join(bin, "log");
    write(join(bin, "herdr"), "#!/bin/sh", `echo "$@" >> '${log}'`);
    chmodSync(join(bin, "herdr"), 0o755);
    const script = `const { guardPanes } = await import(${JSON.stringify(resolve("research/batch/guard.ts"))});
const guard = guardPanes("ctrl+c");
for (const pane of ["w1:p1", "w1:p2", "w1:p3"]) guard.add(pane);
guard.remove("w1:p2");
${then}`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    await new Promise((done) => child.on("exit", done));
    return () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  }

  const keys = ["pane send-keys w1:p1 ctrl+c", "pane send-keys w1:p3 ctrl+c"];

  it.each(["SIGINT", "SIGTERM", "SIGHUP", "SIGKILL"])("keys the guarded panes when %s ends the batch", async (name) => {
    const sent = await guardProcess(`process.kill(process.pid, "${name}"); setInterval(() => {}, 1000);`);
    await vi.waitFor(() => expect(sent()).toEqual(keys), { timeout: 5_000 });
  });

  it("sends nothing when every pane has been removed", async () => {
    const sent = await guardProcess(`guard.remove("w1:p1"); guard.remove("w1:p3"); guard.end();`);
    await new Promise((done) => setTimeout(done, 500));
    expect(sent()).toEqual([]);
  });

  /** A herdr whose hosts never finish, and in which panes stop existing while the first one runs. */
  function closingByHand(close: (pane: string) => boolean) {
    const herdr = fake({});
    const closed = new Set<string>();
    let first: string | null = null;
    const gone = (pane: string) => {
      if (closed.has(pane)) throw new Error(`Command failed: herdr pane\n{"error":{"code":"pane_not_found"}}`);
    };
    const deps: Deps = {
      ...herdr.deps,
      herdr(call) {
        if (call[1] === "get" && !first && herdr.commands().length === 1) {
          first = call[2];
          for (let n = 1; n <= 9; n++) if (close(`p${n}`)) closed.add(`p${n}`);
          closed.add(first);
        }
        if (["get", "run", "send-keys", "close", "split"].includes(call[1])) gone(call[2]);
        return herdr.deps.herdr(call);
      },
    };
    return { herdr, deps };
  }

  const threeRuns = (out: string) => args(out, "--repeat", "3", "--parallel", "1");

  it("gives a slot whose pane was closed by hand a new pane for the next run", async () => {
    const out = tmpPath();
    const { herdr, deps } = closingByHand(() => false);
    await batch(threeRuns(out), deps);
    const rows = readEvents(join(out, "results.jsonl"));
    expect(rows.map((row) => row.end_reason)).toEqual(["herdr_error", "timeout", "timeout"]);
    expect(herdr.output).toContain("WARNING: pane p3 is gone; the next run uses a new pane");
  });

  it("stops without a line for the queued runs when no new pane can be made", async () => {
    const out = tmpPath();
    const { herdr, deps } = closingByHand(() => true);
    await expect(batch(threeRuns(out), deps)).rejects.toThrow(
      "Pane p3 is gone and no new pane could be made. Stopped.",
    );
    expect(readEvents(join(out, "results.jsonl")).map((row) => row.end_reason)).toEqual(["herdr_error"]);
    expect(herdr.commands()).toHaveLength(1);
  });

  /** A session row as opencode leaves it; every row has the same directory and title. A subagent's names its parent. */
  const sessionRow = (db: string, id: string, base: number, parent: string | null = null) =>
    sqlite(
      db,
      `INSERT INTO session_v2 (id, parent_id, project_id, slug, directory, title, version, tokens_input, tokens_output,
        tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated)
       VALUES ('${id}', ${parent ? `'${parent}'` : "NULL"}, 'p', 's', '/repo', 't', '2.4.3', ${base}, ${base + 1}, ${base + 2}, ${base + 3}, ${base + 4}, 1, 1);`,
    );

  it("names each opencode session and sums the tokens of that session and its subagents", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    // Another session in the same directory, such as the user's own.
    sessionRow(herdr.deps.opencodeDb, "ses_someoneelse", 9000);
    sessionRow(herdr.deps.opencodeDb, "ses_theirchild", 9000, "ses_someoneelse");
    const started: { session: string; home: string; base: number }[] = [];
    const deps: Deps = {
      ...herdr.deps,
      herdr(call) {
        if (call[1] === "run" && call[3].includes("'opencode'")) {
          const session = /'--session' '(ses_[0-9a-f]{26})'/.exec(call[3])?.[1] as string;
          const home = /'WEBHAND_HOME=([^']+)'/.exec(call[3])?.[1] as string;
          const base = 100 * (started.length + 1);
          started.push({ session, home, base });
          sessionRow(herdr.deps.opencodeDb, session, base);
          sessionRow(herdr.deps.opencodeDb, `${session}_child`, 10, session);
          sessionRow(herdr.deps.opencodeDb, `${session}_grandchild`, 1, `${session}_child`);
        }
        return herdr.deps.herdr(call);
      },
    };
    await batch(
      ["--tasks", "hotel_filter", "--agent", "opencode", "--repeat", "3", "--parallel", "3", "--out", out],
      deps,
    );

    expect(new Set(started.map((run) => run.session)).size).toBe(3);
    const rows = readEvents(join(out, "results.jsonl"));
    expect(rows).toHaveLength(3);
    for (const { session, home, base } of started) {
      const row = rows.find((one) => one.session_id === session);
      expect(row?.log.startsWith(home)).toBe(true);
      expect(row?.tokens).toEqual({
        tokens_input: base + 11,
        tokens_output: base + 14,
        tokens_reasoning: base + 17,
        tokens_cache_read: base + 20,
        tokens_cache_write: base + 23,
      });
    }
  });

  /** A message row; `data` is its JSON, such as the notice opencode's service adds to a session it resumes. */
  const messageRow = (db: string, session: string, id: string, data: unknown) =>
    sqlite(
      db,
      `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
       VALUES ('${id}', '${session}', 'synthetic', 9, 1, 1, '${JSON.stringify(data)}');`,
    );
  const restart = {
    metadata: { notice: "restart" },
    text: "The server restarted while you were working. Continue from where you left off without repeating completed work.",
    description: "Continuing after restart",
  };

  /**
   * One opencode run whose session is written at launch, beside a restart notice in another session (a parallel run)
   * and other messages in its own. `resume` adds restart notices to the session and its subagent: at launch; once the
   * run's line is written; at launch, then gone when the line is written; or in a rerun of the finished batch.
   */
  async function resumedRun(resume: "none" | "launch" | "late" | "gone" | "rerun", db?: string) {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    const opencodeDb = db ?? herdr.deps.opencodeDb;
    let session = "";
    let lineWritten = false;
    const notices = () => {
      messageRow(opencodeDb, session, "msg_1", restart);
      messageRow(opencodeDb, `${session}_child`, "msg_2", restart);
    };
    const deps: Deps = {
      ...herdr.deps,
      opencodeDb,
      herdr(call) {
        if (call[1] === "run" && call[3].includes("'opencode'")) {
          session = /'--session' '(ses_[0-9a-f]{26})'/.exec(call[3])?.[1] as string;
          sessionRow(opencodeDb, session, 100);
          sessionRow(opencodeDb, `${session}_child`, 10, session);
          if (!db) {
            sessionRow(opencodeDb, "ses_parallel", 100);
            messageRow(opencodeDb, "ses_parallel", "msg_p", restart);
            messageRow(opencodeDb, session, "msg_u", { text: "say hi" });
            messageRow(opencodeDb, session, "msg_c", { metadata: { notice: "compaction" } });
          }
          if (resume === "launch" || resume === "gone") notices();
        }
        if (call[1] === "close" && session && !lineWritten && existsSync(join(out, "results.jsonl"))) {
          lineWritten = true;
          if (resume === "late") notices();
          if (resume === "gone") sqlite(opencodeDb, "DELETE FROM session_message WHERE id IN ('msg_1', 'msg_2');");
        }
        return herdr.deps.herdr(call);
      },
    };
    const command = ["--tasks", "hotel_filter", "--agent", "opencode", "--out", out];
    await batch(command, deps);
    if (resume === "rerun") {
      notices();
      await batch(command, deps);
    }
    return { row: readEvents(join(out, "results.jsonl"))[0], output: herdr.output.join("\n"), session };
  }

  it("records how often a server resumed an opencode session, and warns, without changing the result", async () => {
    const run = await resumedRun("launch");
    expect(run.row).toMatchObject({ restarts: 2, verified: true, end_reason: "run_end" });
    expect(run.output).toMatch(/WARNING: hotel_filter #1 session ses_[0-9a-f]{26} was resumed 2 time\(s\)/);
    expect(run.output).toContain("RESTARTS 1/1");
    expect(run.output).toContain("  hotel_filter #1 restarts=2 verified=true");
  });

  it("records zero restarts for an opencode session no server resumed, whatever other sessions hold", async () => {
    const run = await resumedRun("none");
    expect(run.row.restarts).toBe(0);
    expect(run.output).not.toContain("WARNING");
    expect(run.output).toContain("RESTARTS 0/1");
    expect(run.output).not.toContain("RESTARTS_UNCHECKED");
  });

  it("reads restarts again at the end, for a session resumed after its line was written", async () => {
    const run = await resumedRun("late");
    expect(run.row).toMatchObject({ restarts: 2, verified: true });
    expect(run.output).toMatch(/WARNING: hotel_filter #1 session ses_[0-9a-f]{26} was resumed 2 time\(s\)/);
    expect(run.output).toContain("RESTARTS 1/1");
  });

  it("keeps the restarts it read when fewer are read at the end", async () => {
    const run = await resumedRun("gone");
    expect(run.row.restarts).toBe(2);
    expect(run.output).toContain("RESTARTS 1/1");
  });

  it("reads the restarts of finished runs again when the batch is rerun", async () => {
    const run = await resumedRun("rerun");
    expect(run.row.restarts).toBe(2);
    expect(run.output.split("\n").filter((line) => line.startsWith("RESTARTS "))).toEqual([
      "RESTARTS 0/1 (runs a server resumed after a restart / runs checked)",
      "RESTARTS 1/1 (runs a server resumed after a restart / runs checked)",
    ]);
  });

  it("counts a run apart as unchecked when its restarts cannot be read", async () => {
    // A database from before session_message: the tokens are read, the restarts are not.
    const old = join(tmpPath(), "opencode.db");
    sqlite(old, SESSION_V2);
    const run = await resumedRun("none", old);
    expect(run.row.restarts).toBeNull();
    expect(run.output).toContain("RESTARTS 0/0");
    expect(run.output).toContain("RESTARTS_UNCHECKED 1 run(s): restarts could not be read");
  });

  it("records no restarts for a host that does not resume sessions", async () => {
    const out = tmpPath();
    const claude = fake({ hotel_filter: true });
    await batch(args(out), claude.deps);
    expect(readEvents(join(out, "results.jsonl"))[0]).not.toHaveProperty("restarts");
    expect(claude.output.join("\n")).not.toContain("RESTARTS");
  });

  it("records no opencode tokens when the named session was never written", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    sessionRow(herdr.deps.opencodeDb, "ses_someoneelse", 9000);
    await batch(["--tasks", "hotel_filter", "--agent", "opencode", "--out", out], herdr.deps);
    expect(readEvents(join(out, "results.jsonl"))[0].tokens).toBeNull();
  });

  it("starts pi with /skill: prompts, no model unless named, and its guard only for WebArena", async () => {
    const out = tmpPath();
    const research = fake({ hotel_filter: true });
    await batch(["--tasks", "hotel_filter", "--agent", "pi", "--out", out], research.deps);
    const one = research.commands()[0];
    expect(one).toContain("'pi' '--approve'");
    expect(one).toContain("'/skill:webhand-research hotel_filter (session: new)'");
    expect(one).not.toContain("'--model'");
    expect(one).not.toContain("pi-deny.ts");
    expect(readEvents(join(out, "results.jsonl"))[0]).toMatchObject({ agent: "pi", model: null, verified: true });

    const webarenaOut = tmpPath();
    const webarena = fake({});
    await batch(
      ["--webarena", "0", "--agent", "pi", "--model", "anthropic/claude", "--out", webarenaOut],
      webarena.deps,
    );
    const command = webarena.commands()[0];
    expect(command).toContain("'--model' 'anthropic/claude'");
    expect(command).toContain("'/skill:webhand-webarena-research 0 (session: new)");
    expect(command).toContain("pi-deny.ts");
    const deny = JSON.parse(/'WEBHAND_PI_DENY=([^']+)'/.exec(command)?.[1] ?? "{}");
    expect(deny.paths).toContain(webarenaOut);
    expect(deny.commands).not.toContain(webarenaOut);
    expect(deny.patterns).toContain("eval_result\\.json");
  });
});

describe("research/batch.ts sessions of a run", () => {
  const step = { type: "step" };
  const homeIn = (command: string) => /'WEBHAND_HOME=([^']+)'/.exec(command)?.[1] as string;
  const session = (home: string, stamp: string, ...lines: unknown[]) =>
    write(join(home, "runs", stamp, "hotel_filter.jsonl"), { type: "run_start" }, ...lines);
  const end = (verified: boolean, actions: number) => ({ type: "run_end", status: "done", verified, actions });

  it("counts task verification and clean sessions independently", () => {
    const recovered = {
      verified: false,
      sessions: [
        { status: "abandoned", verified: false, actions: 0, run_end: true },
        { status: "done", verified: true, actions: 6, run_end: true },
      ],
    };
    const clean = {
      verified: true,
      sessions: [{ status: "done", verified: true, actions: 2, run_end: true }],
    };
    const verifiedButBlocked = {
      verified: true,
      sessions: [{ status: "blocked", verified: true, actions: 3, run_end: true }],
    };
    const unchecked = { verified: true };

    expect(taskVerifiedOf(recovered)).toBe(true);
    expect(runCleanOf(recovered)).toBe(false);
    expect(taskVerifiedOf(clean)).toBe(true);
    expect(runCleanOf(clean)).toBe(true);
    expect(taskVerifiedOf(verifiedButBlocked)).toBe(true);
    expect(runCleanOf(verifiedButBlocked)).toBe(false);
    expect(taskVerifiedOf(unchecked)).toBe(true);
    expect(runCleanOf(unchecked)).toBeNull();
  });

  /** A batch whose runs leave one finished session, then what `more` adds at the given herdr command. */
  async function run(out: string, at: "run" | "close", more: (home: string) => void) {
    const herdr = fake({});
    let home = "";
    const deps: Deps = {
      ...herdr.deps,
      herdr(call) {
        const result = herdr.deps.herdr(call);
        if (call[1] === "run" && call[3].includes("'claude'")) {
          home = homeIn(call[3]);
          session(home, "1", step, end(false, 1));
          if (at === "run") more(home);
        }
        // The run's pane closes after its line is written.
        if (call[1] === "close" && at === "close" && home) {
          more(home);
          home = "";
        }
        return result;
      },
    };
    await batch(args(out), deps);
    return { row: readEvents(join(out, "results.jsonl"))[0], output: herdr.output };
  }

  it("keeps the result of the first run_end and records every session of the task", async () => {
    const out = tmpPath();
    const { row, output } = await run(out, "run", (home) => {
      session(home, "2", step, step, end(true, 2));
      write(join(home, "runs", "3", "adhoc.jsonl"), { type: "run_start" }, end(true, 0));
    });
    expect(row).toMatchObject({
      verified: false,
      status: "done",
      log: join(row.home, "runs", "1", "hotel_filter.jsonl"),
    });
    expect(row.sessions).toEqual([
      { log: row.log, status: "done", verified: false, actions: 1, run_end: true },
      {
        log: join(row.home, "runs", "2", "hotel_filter.jsonl"),
        status: "done",
        verified: true,
        actions: 2,
        run_end: true,
      },
    ]);
    expect(output).toContain("VERIFIED 1/1 (100%)");
    expect(output).toContain("RUN_CLEAN 0/1 (all sessions ended done and verified)");
    expect(output).toContain("RUN_CLEAN_UNCHECKED 0/1");
    expect(output).toContain("RUN_NOT_CLEAN 1: hotel_filter #1");
    expect(output.join("\n")).toContain("MULTI_SESSION 1/1");
    expect(output.join("\n")).toContain(
      "task_verified=true run_clean=false: done verified=false actions=1 | done verified=true actions=2",
    );
  });

  it("waits past an abandoned session while the host works on, until the host stops", async () => {
    const out = tmpPath();
    const herdr = fake({});
    let home = "";
    let polls = 0;
    const deps: Deps = {
      ...herdr.deps,
      herdr(call) {
        const result = herdr.deps.herdr(call);
        if (call[1] === "run" && call[3].includes("'claude'")) {
          home = homeIn(call[3]);
          session(home, "1", { type: "run_end", status: "abandoned", verified: false, actions: 0 });
        }
        if (call[1] !== "get" || !home) return result;
        // Longer than the minute a run is given to settle after its run_end.
        if (++polls < 20) return JSON.stringify({ result: { pane: { agent_status: "working" } } });
        if (polls === 20) session(home, "2", step, end(true, 1));
        return JSON.stringify({ result: { pane: { agent_status: "idle" } } });
      },
    };
    await batch(args(out), deps);
    const row = readEvents(join(out, "results.jsonl"))[0];
    expect(row).toMatchObject({ status: "abandoned", end_reason: "run_end" });
    expect(row.sessions[1]).toMatchObject({ status: "done", verified: true, run_end: true });
  });

  it("records a session without run_end that starts after the line was written", async () => {
    const { row, output } = await run(tmpPath(), "close", (home) => session(home, "2", step));
    expect(row.verified).toBe(false);
    expect(row.sessions[1]).toMatchObject({ status: null, verified: null, actions: 1, run_end: false });
    expect(output.join("\n")).toContain("MULTI_SESSION 1/1");
    expect(output.join("\n")).toContain("no run_end actions=1");
  });

  it("does not count webhand query's adhoc.jsonl as a session", async () => {
    const { row, output } = await run(tmpPath(), "run", (home) =>
      write(join(home, "runs", "2", "adhoc.jsonl"), { type: "run_start" }),
    );
    expect(row.sessions).toHaveLength(1);
    expect(output.join("\n")).toContain("MULTI_SESSION 0/1");
  });

  it("gives each repeated run the sessions of its own home", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    let runs = 0;
    const deps: Deps = {
      ...herdr.deps,
      herdr(call) {
        const result = herdr.deps.herdr(call);
        if (call[1] === "run" && call[3].includes("'claude'") && ++runs === 2) {
          session(homeIn(call[3]), "z", end(true, 1));
        }
        return result;
      },
    };
    await batch(args(out, "--repeat", "2", "--parallel", "1"), deps);
    const rows = readEvents(join(out, "results.jsonl"));
    expect(rows.map((row) => row.sessions.map((one: { log: string }) => one.log))).toEqual([
      [join(rows[0].home, "runs", "now", "hotel_filter.jsonl")],
      [join(rows[1].home, "runs", "now", "hotel_filter.jsonl"), join(rows[1].home, "runs", "z", "hotel_filter.jsonl")],
    ]);
    expect(herdr.output.join("\n")).toContain("MULTI_SESSION 1/2");
  });

  it.each(["run", "close"] as const)(
    "writes the line and counts the run as unchecked when a log added at %s cannot be read",
    async (at) => {
      const { row, output } = await run(tmpPath(), at, (home) =>
        write(join(home, "runs", "2", "hotel_filter.jsonl"), "null"),
      );
      expect(row.home).toBeTruthy();
      expect(row).not.toHaveProperty("sessions");
      expect(output.join("\n")).toContain("WARNING: could not read the sessions of");
      expect(output.join("\n")).toContain("MULTI_SESSION 0/0");
      expect(output).toContain("SESSIONS_UNCHECKED 1 run(s): no session log read");
    },
  );

  it("does not guess a home that two old rows could have run in", () => {
    const out = tmpPath();
    session(join(out, "homes", "hotel_filter-1-0000000a"), "1", end(true, 1));
    const old = { task: "hotel_filter", n: 1, log: null };
    write(join(out, "results.jsonl"), { ...old, model: "a" }, { ...old, model: "b" });
    const output: string[] = [];
    batchSessions([out], (text) => output.push(text));
    expect(output.join("\n")).toContain("MULTI_SESSION 0/0");
    expect(output).toContain("SESSIONS_UNCHECKED 2 run(s): no session log read");
  });

  it("keeps the sessions a line holds after their logs are removed", async () => {
    const out = tmpPath();
    const { row } = await run(out, "run", (home) => session(home, "2", end(true, 1)));
    rmSync(join(row.home, "runs"), { recursive: true });
    const output: string[] = [];
    batchSessions([out], (text) => output.push(text));
    expect(output.join("\n")).toContain("MULTI_SESSION 1/1");
  });

  it("reads a finished folder again without writing it, counting what it cannot read as unchecked", async () => {
    const out = tmpPath();
    const { row } = await run(out, "run", () => {});
    session(row.home, "2", end(true, 0)); // After the batch ended.
    const old = (task: string, n: number, log: string | null) => ({ task, n, model: "m", verified: null, log });
    const home = (name: string) => join(out, "homes", name);
    // Rows from before `home`: found by the log's path, by the only folder of that name, or not at all.
    session(home("hotel_filter-2-0000000a"), "1", end(true, 1));
    session(home("hotel_filter-3-0000000b"), "1", end(true, 1));
    session(home("hotel_filter-3-0000000b"), "2", end(true, 1));
    for (const name of ["hotel_filter-4-0000000c", "hotel_filter-4-0000000d"]) session(home(name), "1", end(true, 1));
    const results = join(out, "results.jsonl");
    const lines = [
      row,
      // A log path from before the folder was moved.
      old("hotel_filter", 2, "/moved/homes/hotel_filter-2-0000000a/runs/1/hotel_filter.jsonl"),
      old("hotel_filter", 3, null),
      old("hotel_filter", 4, null),
      old("webarena_0", 1, null),
    ];
    write(results, ...lines);
    const before = readFileSync(results, "utf8");
    const output: string[] = [];
    batchSessions([out], (text) => output.push(text));
    expect(output.join("\n")).toContain("MULTI_SESSION 2/3");
    expect(output).toContain("SESSIONS_UNCHECKED 1 run(s): no session log read");
    expect(output).toContain("WEBARENA_SKIPPED 1 run(s): their sessions are not counted");
    expect(readFileSync(results, "utf8")).toBe(before);
    expect(() => batchSessions([tmpPath()], () => {})).toThrow("No results.jsonl");
  });
});

describe("research/batch.ts opencode sessions left running", () => {
  const argv = (out: string) => ["--tasks", "hotel_filter", "--agent", "opencode", "--out", out];
  const left = (db: string, id: string, suspended: number | null, parent: string | null = null) =>
    sqlite(
      db,
      `INSERT INTO session_v2 (id, parent_id, project_id, slug, directory, version, time_created, time_updated,
        time_suspended) VALUES ('${id}', ${parent ? `'${parent}'` : "NULL"}, 'p', 's', '/repo', '2.4.3', 1, 1, ${suspended});`,
    );
  const started = (out: string, ...ids: string[]) =>
    write(join(out, "started.jsonl"), ...ids.map((id) => ({ session_id: id, task: "hotel_filter", home: "h" })));
  const warned = (output: string[]) => output.filter((line) => line.includes("still marked as running"));

  /** A batch on a DIR that an earlier batch left `ids` in, with no result line. */
  async function again(ids: string[], rows: (db: string) => void) {
    const out = tmpPath();
    started(out, ...ids);
    const herdr = fake({ hotel_filter: true });
    rows(herdr.deps.opencodeDb);
    await batch(argv(out), herdr.deps);
    return { out, herdr };
  }

  it("records a run's session id before its host is launched", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    let atLaunch: unknown[] = [];
    await batch(argv(out), {
      ...herdr.deps,
      herdr(call) {
        if (call[1] === "run" && call[3].includes("'opencode'")) atLaunch = readEvents(join(out, "started.jsonl"));
        return herdr.deps.herdr(call);
      },
    });
    const [row] = readEvents(join(out, "results.jsonl"));
    expect(atLaunch).toEqual([{ session_id: row.session_id, task: "hotel_filter", home: row.home }]);
  });

  it("records no session ids for a host that does not resume sessions", async () => {
    const out = tmpPath();
    await batch(args(out), fake({ hotel_filter: true }).deps);
    expect(existsSync(join(out, "started.jsonl"))).toBe(false);
  });

  it("warns of a marked session with no result line, with the command and when not to run it", async () => {
    const { herdr } = await again(["ses_left", "ses_parent", "ses_idle", "ses_never"], (db) => {
      left(db, "ses_left", 5);
      left(db, "ses_parent", null);
      left(db, "ses_child", 5, "ses_parent");
      left(db, "ses_idle", null);
      left(db, "ses_theirs", 5);
    });
    expect(warned(herdr.output).map((line) => /ses_\w+/.exec(line)?.[0])).toEqual(["ses_left", "ses_parent"]);
    const text = herdr.output.join("\n");
    expect(text).toContain("may be running now");
    expect(text).toContain("Only while the service is running (check with `opencode service status`)");
    expect(text).toContain("opencode api post /api/session/ses_left/interrupt");
    expect(text).toContain("While the service is stopped, do not run that command: it starts the service");
    expect(text).not.toContain("ses_theirs");
    expect(herdr.calls.flat().join(" ")).not.toContain("interrupt");
  });

  it("does not warn of a marked session that has a result line", async () => {
    const out = tmpPath();
    const herdr = fake({ hotel_filter: true });
    await batch(argv(out), herdr.deps);
    const [row] = readEvents(join(out, "results.jsonl"));
    left(herdr.deps.opencodeDb, row.session_id, 5);
    await batch(argv(out), herdr.deps);
    expect(warned(herdr.output)).toEqual([]);
  });

  it("says so when the database cannot be read", async () => {
    const { herdr } = await again(["ses_left"], (db) => rmSync(db));
    expect(herdr.output.join("\n")).toContain("WARNING: could not check 1 started session(s)");
    expect(warned(herdr.output)).toEqual([]);
  });

  it("does not query an id that is not of the form the batch writes", async () => {
    const { herdr } = await again(["x' OR '1'='1"], (db) => left(db, "ses_theirs", 5));
    expect(herdr.output.join("\n")).not.toContain("WARNING");
  });
});

describe("research/batch/agents/opencode-hangup.ts", () => {
  const wrapper = resolve("research/batch/agents/opencode-hangup.ts");
  /** A host that writes its pid, then each signal it gets; on SIGINT it ends with `code`, or goes on when null. */
  const HOST = `const { appendFileSync } = require("node:fs");
const [log, code] = process.argv.slice(1);
const note = (what) => appendFileSync(log, what + "\\n");
for (const signal of ["SIGINT", "SIGHUP"])
  process.on(signal, () => { note(signal); if (signal === "SIGINT" && code !== "null") setTimeout(() => process.exit(+code), 200); });
setInterval(() => {}, 1000);
note(String(process.pid));`;

  async function until(check: () => boolean) {
    for (let n = 0; n < 200 && !check(); n++) await new Promise((done) => setTimeout(done, 50));
    expect(check()).toBe(true);
  }

  async function wrapped(code: number | null) {
    const log = join(tmpPath(), "host.log");
    const env = { ...process.env, WEBHAND_HANGUP_GRACE_S: "1", WEBHAND_HANGUP_KILL_S: "1" };
    const child = spawn(process.execPath, [wrapper, process.execPath, "-e", HOST, log, String(code)], { env });
    const exit = new Promise<number | null>((done) => child.on("exit", done));
    const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
    await until(() => lines().length === 1);
    const host = Number(lines()[0]);
    return { child, exit, host, got: () => lines().slice(1) };
  }

  it("passes the signals of a closing pane on as one SIGINT and ends with the host's code", async () => {
    const run = await wrapped(130);
    for (const signal of ["SIGHUP", "SIGHUP", "SIGINT", "SIGTERM"] as const) run.child.kill(signal);
    expect(await run.exit).toBe(130);
    expect(run.got()).toEqual(["SIGINT"]);
  });

  it("sends no second SIGINT when the wrapper is killed after it has passed one on", async () => {
    const run = await wrapped(null);
    run.child.kill("SIGHUP");
    await until(() => run.got().includes("SIGINT"));
    run.child.kill("SIGKILL");
    await until(() => !processAlive(run.host));
    expect(run.got()).toEqual(["SIGINT"]);
  }, 20_000);

  it("interrupts, then kills, a host whose wrapper was killed", async () => {
    const run = await wrapped(null);
    run.child.kill("SIGKILL");
    await until(() => run.got().includes("SIGINT"));
    await until(() => !processAlive(run.host));
    expect(run.got()).toEqual(["SIGINT"]);
  }, 20_000);
});

describe("detectCallerAgent", () => {
  const fromTable = (table: Record<number, { comm: string; ppid: number } | null>) => (pid: number) =>
    table[pid] ?? null;

  it("prefers ANTIGRAVITY_SOURCE_METADATA and Claude env vars before walking processes", () => {
    const neverCalled = vi.fn(() => null);
    expect(detectCallerAgent({ ANTIGRAVITY_SOURCE_METADATA: "1", CLAUDECODE: "1" }, neverCalled, 100)).toBe("agy");
    expect(detectCallerAgent({ CLAUDECODE: "1" }, neverCalled, 100)).toBe("claude");
    expect(detectCallerAgent({ CLAUDE_CODE_SESSION_ID: "sess-1" }, neverCalled, 100)).toBe("claude");
    expect(detectCallerAgent({ AI_AGENT: "pi" }, neverCalled, 100)).toBe("pi");
    expect(detectCallerAgent({ PI_CODING_AGENT: "true" }, neverCalled, 100)).toBe("pi");
    expect(neverCalled).not.toHaveBeenCalled();
  });

  it.each([
    ["agy", "agy"],
    ["  agy.js  ", "agy"],
    ["antigravity", "agy"],
    ["antigravity-cli", "agy"],
    ["claude", "claude"],
    ["claude-code", "claude"],
    ["pi", "pi"],
    ["pi-coding-agent", "pi"],
  ] as const)("detects %s from process comm as %s", (comm, expected) => {
    const read = fromTable({ 50: { comm: "node", ppid: 40 }, 40: { comm: "bash", ppid: 30 }, 30: { comm, ppid: 1 } });
    expect(detectCallerAgent({}, read, 50)).toBe(expected);
  });

  it("checks ANTIGRAVITY_AGENTAPI_EXE after ancestor processes and falls back to claude", () => {
    const plain = fromTable({ 50: { comm: "zsh", ppid: 1 } });
    expect(detectCallerAgent({ ANTIGRAVITY_AGENTAPI_EXE: "/usr/bin/agy-api" }, plain, 50)).toBe("agy");
    expect(detectCallerAgent({}, plain, 50)).toBe("claude");

    const underClaude = fromTable({ 50: { comm: "claude", ppid: 1 } });
    expect(detectCallerAgent({ ANTIGRAVITY_AGENTAPI_EXE: "/usr/bin/agy-api" }, underClaude, 50)).toBe("claude");
  });

  it("handles ps failures, pid boundaries, self/cycle ppid, and the 10-hop depth limit safely", () => {
    expect(
      detectCallerAgent(
        {},
        () => {
          throw new Error("ps failed");
        },
        50,
      ),
    ).toBe("claude");

    const readNull = vi.fn(() => null);
    expect(detectCallerAgent({}, readNull, 50)).toBe("claude");
    expect(readNull).toHaveBeenCalledTimes(1);

    const readZero = vi.fn(() => ({ comm: "agy", ppid: 1 }));
    expect(detectCallerAgent({}, readZero, 0)).toBe("claude");
    expect(detectCallerAgent({}, readZero, 1)).toBe("claude");
    expect(readZero).not.toHaveBeenCalled();

    const selfLoop = vi.fn(() => ({ comm: "bash", ppid: 50 }));
    expect(detectCallerAgent({}, selfLoop, 50)).toBe("claude");
    expect(selfLoop).toHaveBeenCalledTimes(1);

    const cycle = vi.fn(fromTable({ 100: { comm: "node", ppid: 200 }, 200: { comm: "bash", ppid: 100 } }));
    expect(detectCallerAgent({}, cycle, 100)).toBe("claude");
    expect(cycle).toHaveBeenCalledTimes(2);

    const deepTable: Record<number, { comm: string; ppid: number }> = {};
    for (let i = 0; i < 10; i++) {
      deepTable[100 - i] = { comm: "bash", ppid: 100 - i - 1 };
    }
    deepTable[90] = { comm: "agy", ppid: 1 };
    const deepRead = vi.fn(fromTable(deepTable));
    expect(detectCallerAgent({}, deepRead, 100)).toBe("claude");
    expect(deepRead).toHaveBeenCalledTimes(10);

    // 10th node itself (index 9) is still checked.
    deepTable[91] = { comm: "agy", ppid: 90 };
    expect(detectCallerAgent({}, fromTable(deepTable), 100)).toBe("agy");
  });
});

describe("pi WebArena guard", () => {
  it("blocks answer files and other runs, but allows the run's own --out-dir command", () => {
    vi.stubEnv(
      "WEBHAND_PI_DENY",
      JSON.stringify({
        paths: ["/repo/state", "/home/u/.webhand/runs", "/out"],
        commands: ["/repo/state", "/home/u/.webhand/runs"],
        patterns: ["webarena-verified.*\\.json", "eval_result\\.json"],
      }),
    );
    type Handler = (event: { toolName: string; input: Record<string, unknown> }) => unknown;
    let handler: Handler = () => undefined;
    piDeny({
      on: (_event, fn) => {
        handler = fn;
      },
    });
    const call = (input: Record<string, unknown>) => handler({ toolName: "bash", input });
    try {
      expect(call({ path: "/out/0/webhand.jsonl" })).toMatchObject({ block: true });
      expect(call({ path: "/repo/state/session.json" })).toMatchObject({ block: true });
      expect(call({ command: "node research/webhand.ts x --out-dir /out" })).toBeUndefined();
      expect(call({ command: "cat /home/u/.webhand/runs/r/x.jsonl" })).toMatchObject({ block: true });
      expect(call({ command: "cat webarena-verified_0.json" })).toMatchObject({ block: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
