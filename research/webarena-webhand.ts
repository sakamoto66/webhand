/**
 * The `webhand` command of a WebArena batch run. Not shipped. The host is an ordinary user of `webhand` and knows of
 * no task: WEBHAND_WEBARENA_TASK and WEBHAND_WEBARENA_OUT name it. `start` takes the task's GOAL, start URL, sign-in
 * and HAR path, as `webarena.ts start --task-id` does, without saying so. Every other command is webhand's own.
 */

import { UsageError } from "../src/args.ts";
import type { IO } from "../src/cli.ts";
import { CliExit, OK } from "../src/commands/context.ts";
import { runMcpStdioServer } from "../src/mcp/server.ts";
import type { McpToolHooks } from "../src/mcp/tools.ts";
import * as session from "../src/storage/session.ts";
import { spawnWatcher, startWatched } from "./session-reaper.ts";
import { COMMANDS, prepareWebArenaSession } from "./webarena/commands.ts";
import { materializeHar } from "./webarena/har.ts";
import { WebArenaError } from "./webarena/sites.ts";

/** The lines `do --task-id` adds, which would tell the host of the benchmark. */
const ABOUT_TASK = /^(WARNING: ignored |WEBARENA_TASK:|START_URLS:|AUTO_LOGIN:|RESET_BOOKMARKS )/;

const quietMcpIO: IO = {
  // Never write anything to stdout under MCP stdio transport.
  out: () => {},
  err: (text) => {
    if (!ABOUT_TASK.test(text)) process.stderr.write(text);
  },
};

interface WebArenaHarMeta {
  task_dir?: string;
  trace_file_name?: string;
  har_file_name?: string;
}

function materializeFromMeta(meta: unknown): void {
  const wa = (meta as { webarena?: WebArenaHarMeta } | null | undefined)?.webarena;
  if (wa?.task_dir && wa.trace_file_name && wa.har_file_name) {
    materializeHar(wa.task_dir, wa.trace_file_name, wa.har_file_name);
  }
}

/**
 * MCP tool hooks for WebArena batch runs: keeps the host's `goal` and `url` while attaching
 * HAR recording, `webhand.jsonl` logging, pre-authentication, idle-browser watching, and canonical HAR materialization.
 */
export function createWebArenaMcpHooks(taskIdRaw?: string, outDirRaw?: string): McpToolHooks {
  return {
    async beforeTool(name, args) {
      const sid = typeof args.session === "string" && args.session.trim() ? args.session.trim() : session.DEFAULT_ID;
      if (name === "browser_session" && args.action === "close") {
        session.use(sid);
        const meta = session.load()?.meta;
        return {
          args,
          after: () => {
            session.use(sid);
            if (!session.load()) materializeFromMeta(meta);
          },
        };
      }
      if (name !== "browser_do") return { args };
      session.use(sid);
      const existing = session.load();
      if (existing || !taskIdRaw || !outDirRaw) {
        const meta = existing?.meta;
        return {
          args,
          hooks: {
            beforeStart: async (chromeState) => {
              spawnWatcher(chromeState);
            },
          },
          ...(args.close
            ? {
                after: () => {
                  session.use(sid);
                  if (!session.load()) materializeFromMeta(meta);
                },
              }
            : {}),
        };
      }
      const prepared = prepareWebArenaSession(taskIdRaw, outDirRaw, {
        explicitAuth: Boolean(args.auth),
        io: quietMcpIO,
        watch: true,
      });
      return {
        args: { ...args, har: prepared.harPath },
        hooks: prepared.hooks,
        ...(args.close
          ? {
              after: () => {
                session.use(sid);
                if (!session.load()) materializeFromMeta(prepared.hooks.meta);
              },
            }
          : {}),
      };
    },
    onCloseFallback(sid, state) {
      return {
        after: () => {
          session.use(sid);
          if (!session.load()) materializeFromMeta(state.meta);
        },
      };
    },
  };
}

export async function run(argv: string[], io?: IO): Promise<number> {
  const id = process.env.WEBHAND_WEBARENA_TASK;
  const out = process.env.WEBHAND_WEBARENA_OUT;
  if (argv[0] === "mcp") {
    await runMcpStdioServer({ toolHooks: createWebArenaMcpHooks(id, out) });
    return OK;
  }
  const isEntry = argv[0] === "do" || argv[0] === "start";
  if (!isEntry || !id || !out || argv.includes("--help")) return startWatched(argv, io);
  session.use(session.idFrom(argv.slice(1)));
  if (argv[0] === "do" && session.load()) return startWatched(argv, io);
  const write = io?.out ?? ((text: string) => process.stdout.write(text));
  const warn = io?.err ?? ((text: string) => process.stderr.write(text));
  const quiet: IO = {
    ...io,
    out: (text) => void (ABOUT_TASK.test(text) || write(text)),
    err: (text) => void (ABOUT_TASK.test(text) || warn(text)),
  };
  return COMMANDS.do(["--task-id", id, "--out-dir", out, ...argv.slice(1)], quiet);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let code: number;
  try {
    code = await run(process.argv.slice(2));
  } catch (error) {
    const known = error instanceof CliExit || error instanceof UsageError || error instanceof WebArenaError;
    process.stderr.write(
      `${known ? error.message : error instanceof Error ? (error.stack ?? error.message) : error}\n`,
    );
    code = error instanceof UsageError ? 2 : 1;
  }
  // A leftover connection must not keep the process alive after its output is written.
  process.exit(code);
}
