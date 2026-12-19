/** How the process that holds the sessions ends them: the MCP server itself, or its session process (worker.ts). */

import { sleep } from "../core/format.ts";
import { abortInteractiveOps, closeOpenSessionsForShutdown, stopAllActiveRecordings } from "../service/index.ts";
import type { McpToolHooks } from "./tools.ts";

export async function shutdownSessions(options: {
  inFlight: Set<Promise<unknown>>;
  inFlightCloses: Set<Promise<unknown>>;
  /** From here on, a call that has not reached its tool is refused. */
  abort: () => void;
  toolHooks?: McpToolHooks;
}): Promise<void> {
  const { inFlight, inFlightCloses } = options;
  if (inFlight.size > 0) await Promise.race([Promise.allSettled([...inFlight]), sleep(500)]);
  options.abort();
  abortInteractiveOps();
  const [, fallbackReport] = await Promise.all([
    stopAllActiveRecordings().catch(() => false),
    closeOpenSessionsForShutdown(options.toolHooks?.onCloseFallback).catch(() => ({
      waitedForInProgressClose: false,
      abortedInFlight: false,
    })),
  ]);
  if (inFlight.size > 0) {
    const waitMs = fallbackReport.waitedForInProgressClose || inFlightCloses.size > 0 ? 2000 : 500;
    await Promise.race([Promise.allSettled([...inFlight]), sleep(waitMs)]);
  }
  await Promise.resolve(options.toolHooks?.onShutdown?.()).catch(() => {});
}
