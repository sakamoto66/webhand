/**
 * Interrupts the hosts a batch leaves behind. A host that works in a server does not stop with the batch, and the batch
 * cannot count on running code when it ends: closing its pane kills it half a second later, and SIGKILL at once.
 *
 * The guard is a shell started before any run, in a session of its own, so no signal to the batch or its pane reaches
 * it. The batch writes it the panes whose host is running. When the batch's process is gone, for whatever reason, the
 * pipe closes, and the guard sends the key to the panes still listed. Nothing is started or timed at that moment.
 */

import { spawn } from "node:child_process";
import type { PaneGuard } from "./types.ts";

/** $1 is the key. */
const GUARD = `panes=
while read -r op pane; do
  case $op in
    add) panes="$panes $pane" ;;
    remove)
      rest=
      for one in $panes; do [ "$one" = "$pane" ] || rest="$rest $one"; done
      panes=$rest
      ;;
  esac
done
for pane in $panes; do herdr pane send-keys "$pane" "$1"; done`;

export function guardPanes(key: string): PaneGuard {
  const shell = spawn("sh", ["-c", GUARD, "batch-guard", key], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  // Without a guard the batch still interrupts the hosts it sees the end of.
  shell.on("error", () => {});
  shell.stdin.on("error", () => {});
  shell.unref();
  const tell = (line: string) => shell.stdin.write(`${line}\n`);
  return {
    add: (pane) => tell(`add ${pane}`),
    remove: (pane) => tell(`remove ${pane}`),
    end: () => shell.stdin.end(),
  };
}
