/**
 * Runs `opencode run` in a session of its own, so that closing its pane interrupts it. Not shipped.
 * `node research/batch/agents/opencode-hangup.ts opencode run ...`
 *
 * A pane that closes sends SIGHUP (several times at once) and kills what is still in its session about half a second
 * later. opencode handles SIGHUP itself and then ends without marking the session interrupted. Here the host is out of
 * the terminal's reach: whatever signal arrives (also Ctrl+C) becomes one SIGINT to it, never a second, which would end
 * it before it has interrupted. The exit code is the host's.
 *
 * A watchdog, started before any signal and out of the pane's reach, covers what is left: when this process is gone
 * (killed with its pane, or alone by SIGKILL) and the host is still there GRACE seconds later, it sends SIGINT, and
 * KILL seconds after that kills the host's process group. That bounds the client only: work that OpenCode's service
 * has not been told to stop goes on there.
 */

import { spawn } from "node:child_process";
import { constants } from "node:os";

const GRACE = process.env.WEBHAND_HANGUP_GRACE_S ?? "3";
const KILL = process.env.WEBHAND_HANGUP_KILL_S ?? "10";

/** $1 this process, $2 the host, $3 GRACE, $4 KILL. */
const WATCHDOG = `while kill -0 "$1" 2>/dev/null; do sleep 0.5; done
sleep "$3"
kill -INT "$2" 2>/dev/null || exit 0
sleep "$4"
kill -KILL "-$2" 2>/dev/null`;

// herdr tells a pane's agent by the name of its process, and the host is not in the pane's own processes.
process.title = "opencode";

const [command, ...args] = process.argv.slice(2);
let interrupted = false;

function interrupt(): void {
  if (interrupted) return;
  interrupted = true;
  host.kill("SIGINT");
}

// Before the host starts, so that no signal ends this process and leaves the host behind.
for (const signal of ["SIGHUP", "SIGINT", "SIGQUIT", "SIGTERM"] as const) process.on(signal, interrupt);

const host = spawn(command, args, { detached: true, stdio: "inherit" });
// The terminal tells only its own session of a new size.
process.on("SIGWINCH", () => host.kill("SIGWINCH"));
host.on("error", (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(127);
});
if (host.pid) {
  const watched = [String(process.pid), String(host.pid), GRACE, KILL];
  spawn("sh", ["-c", WATCHDOG, "opencode-watchdog", ...watched], { detached: true, stdio: "ignore" }).unref();
}
host.on("exit", (code, signal) => process.exit(code ?? 128 + constants.signals[signal as NodeJS.Signals]));
