/** The shapes shared by the batch entry, the task sources, the agent adapters and the runner. */

export type TokenCounts = Record<string, number>;
export type AgentName = "claude" | "agy" | "opencode" | "pi";
// biome-ignore lint/suspicious/noExplicitAny: log, transcript and result lines are untyped JSON.
export type Json = any;

/** One run. `data` belongs to its task source and nothing outside that source reads it. */
export interface Job {
  /** The selector as the batch names it: a tasks/ name, or webarena/ID. */
  spec: string;
  /** The name in results.jsonl and in the run log: a tasks/ name, or webarena_ID. */
  task: string;
  /** The task source: research, webarena, or a kind added later. */
  kind: string;
  data: unknown;
}

/** The paths a run must not read, and the command-line fragments it must not name. */
export interface TaskGuard {
  /** Files that hold expected answers or sign-ins. */
  files: string[];
  /** Folders whose contents the path tools must not read. */
  folders: string[];
  /** Folders bash may name even though the path tools may not read them, such as the run's own out. */
  commandFolders: string[];
  /** The same command-line patterns in the forms the hosts match. */
  commands: { regex: string; glob: string }[];
}

/** One task session of a run: its log, and what its run_end says (null without one). */
export interface Session {
  log: string;
  status: string | null;
  verified: boolean | null;
  /** The browser actions: run_end's count, else the step lines written so far. */
  actions: number;
  run_end: boolean;
}

export interface TaskSource {
  kind: string;
  /** The namespace before `/`; null handles bare names (a tasks/ name). */
  prefix: string | null;
  /** The name used in messages, such as WebArena. */
  label: string;
  /** False when a task has one output folder and cannot be repeated. */
  repeatable: boolean;

  /** The names this source accepts, loaded once per batch. */
  list(deps: Deps): string[];
  parse(name: string, known: ReadonlySet<string>, deps: Deps): Job;

  /** The prompt that opens the run. `skill` adds the host's command prefix. */
  prompt(job: Job, out: string, skill: (name: string) => string): string;
  env(job: Job, options: Options): Record<string, string>;
  /** The run logs to watch: one per started run. */
  logs(job: Job, home: string, out: string): string[];
  /** Every session of a run, for MULTI_SESSION; absent when they are not counted. */
  sessions?(job: Job, home: string): Session[];
  /** Directories the managed browser should mount for this task. */
  fixtures?(job: Job): string[];
  /** Null or absent when the run needs no extra guard. */
  guard?(job: Job, env: Record<string, string>, out: string): TaskGuard | null;

  /** True when runs of this job must run one at a time even without --serial. */
  mustRunExclusively?(job: Job, deps: Deps): boolean;
  /** Before the first pane starts, once per source. */
  beforeAll?(jobs: Job[], deps: Deps): void;
  /** Before each run; `firstOfKind` is true for the first run of this source. */
  beforeRun?(
    job: Job,
    context: { parallel: number; serial: boolean; exclusive: boolean; firstOfKind: boolean; resetSerial: boolean },
    deps: Deps,
  ): void;
  /** After all runs: scores and summary lines, in report order. */
  afterAll?(jobs: Job[], rows: Json[], out: string, deps: Deps): string[];
  /** Scores these finished runs now, during the batch (--eval-every); absent when a run is scored as it ends. */
  evalSome?(jobs: Job[], out: string, deps: Deps): void;
  /** Whether a run's line counts as NG for --max-ng: true NG, false OK, null not scored yet. */
  failed?(row: Json, out: string): boolean | null;
  resultLine(row: Json): string;
  /** A legacy selector that means this source's spec, when selected. */
  serialAlias?(name: string, selected: ReadonlySet<string>): string | null;
}

export interface Options {
  model: string | null;
  full: boolean;
  out: string;
}

/** The panes whose host would go on if the batch ended now. `end` lets the guard go. */
export interface PaneGuard {
  add(pane: string): void;
  remove(pane: string): void;
  end(): void;
}

export interface ProcessInfo {
  comm: string;
  ppid: number;
}

export interface Deps {
  /** The database of the machine's batches: whose turn it is, and what each batch plans and has done. */
  registry(): string;
  herdr(args: string[]): string;
  /** Starts a guard that sends `key` to the panes still added to it when the batch's process ends, however it ends. */
  guardPanes(key: string): PaneGuard;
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
  piDir: string;
  piVersion(): string;
  /** Overrides Pi's session storage; null/undefined follows PI_CODING_AGENT_SESSION_DIR, the setting, or the default. */
  piSessionDir?: string | null;
  /** The IDs in the WebArena dataset. */
  webarenaIds(): number[];
  /** The sites belonging to a WebArena task ID. */
  webarenaTaskSites?: (id: number) => string[];
  /** Runs research/webarena.ts and returns its output. */
  webarena(args: string[]): string;
  /** Clears Magento Admin's persistent `ui_bookmark` grid state between WebArena arms/serial tasks. */
  resetWebArenaBookmarks?: () => { container: string; deleted: number } | null;
  /** Recreates a WebArena site container before a --serial task when --reset-serial is set. */
  resetWebArenaSite?: (site: string) => void;
  /** Starts a parent-managed disposable CloakBrowser container so license secrets stay out of child panes. */
  startCloakBrowser?: (options?: {
    fixtureDirs?: { hostPath: string; mountPath: string }[];
  }) => Promise<{ url: string; fixtureBaseUrl?: string; stop(): Promise<void> }>;
  git(...args: string[]): string;
  out(text: string): void;
}

/** What differs between the hosts a run can be started in. */
export interface AgentAdapter {
  name: AgentName;
  /** The default model; null names none, and the command passes no --model. */
  defaultModel: string | null;
  tokenKeys: readonly string[];
  profile(full: boolean): "lean" | "full";
  version(deps: Deps): string;
  createSession(): string | null;
  /** How the host is started, written to its rows when it is not the host's command run in the pane as it is. */
  launch?: string;
  /**
   * For a host whose session outlives its terminal and whose command exits when idle: after run_end the runner waits
   * for that exit, and sends this key to the pane before it closes.
   */
  interruptKey?: string;
  buildEnv(job: Job, home: string, options: Options, task: TaskSource): Record<string, string>;
  buildCommand(
    job: Job,
    env: Record<string, string>,
    session: string | null,
    options: Options,
    task: TaskSource,
  ): string[];
  tokens(deps: Deps, session: string | null): TokenCounts | null;
  /**
   * How many times a server resumed the session after what it took for its own restart; null when that cannot be read.
   * Absent for a host that does not resume sessions.
   */
  restarts?(deps: Deps, session: string | null): number | null;
  /**
   * Whether the host still marks the session or its subagents as running; null when that cannot be read. Only reads
   * files. Absent, with interruptCommand, for a host that does not resume sessions.
   */
  marked?(deps: Deps, session: string): boolean | null;
  /** The command that stops the session by hand. */
  interruptCommand?(session: string): string;
  autoAnswers(home: string): number;
}
