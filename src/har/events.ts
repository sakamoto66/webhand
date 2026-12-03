/**
 * Routes CDP Target.* and Network.* events into HarCollector via a handler table,
 * tracking in-flight body/postData fetches so shutdown can flush them before writing the HAR.
 */

import { sleep } from "../core/format.ts";
import type { CdpMessage, CdpSender } from "./cdp-client.ts";
import type { HarCollector } from "./collector.ts";
import type {
  CdpLoadingFailed,
  CdpLoadingFinished,
  CdpRequestExtraInfo,
  CdpRequestWillBeSent,
  CdpResponseExtraInfo,
  CdpResponseReceived,
} from "./types.ts";

const BODY_TIMEOUT_MS = 2000;
const MAX_POST_DATA_SIZE = 2 * 1024 * 1024;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise.catch(() => null), sleep(ms).then(() => null)]);
}

// biome-ignore lint/suspicious/noExplicitAny: raw CDP event params.
type EventHandler = (sessionId: string, params: any) => void;

/** The fetches still running, so shutdown can wait for them before writing the HAR. */
function inflightTracker() {
  const inflight = new Set<Promise<unknown>>();
  const track = (promise: Promise<unknown>): void => {
    inflight.add(promise);
    promise.finally(() => inflight.delete(promise));
  };
  const wait = async (timeoutMs: number): Promise<void> => {
    const deadline = performance.now() + timeoutMs;
    while (inflight.size > 0) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) return;
      await Promise.race([Promise.allSettled([...inflight]), sleep(remaining)]);
    }
  };
  return { track, wait };
}

const isRecorded = (type: string | undefined): boolean => type === "page" || type === "iframe";

async function enableTarget(send: CdpSender, sessionId: string, type: string | undefined): Promise<void> {
  if (!isRecorded(type)) return;
  try {
    await send("Network.enable", { maxPostDataSize: MAX_POST_DATA_SIZE }, sessionId);
  } catch {
    // Target may have closed before Network.enable finished.
  }
}

/** Enables Network on a newly attached target, then releases it if it waits for the debugger. */
function targetHandler(
  send: CdpSender,
  attachedTargets: Set<string>,
  track: (promise: Promise<unknown>) => void,
  bodyTimeoutMs: number,
): EventHandler {
  const resume = async (sessionId: string, type: string | undefined, enable: boolean, waiting: boolean) => {
    try {
      if (enable) await withTimeout(enableTarget(send, sessionId, type), bodyTimeoutMs);
    } finally {
      if (waiting) {
        await send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
      }
    }
  };
  return (_sessionId, params) => {
    const targetId = params.targetInfo?.targetId as string | undefined;
    const type = params.targetInfo?.type as string | undefined;
    const childSessionId = params.sessionId as string | undefined;
    const waiting = Boolean(params.waitingForDebugger);
    const alreadyAttached = Boolean(targetId && attachedTargets.has(targetId));
    if (targetId && !alreadyAttached) attachedTargets.add(targetId);
    if (!childSessionId) return;
    track(resume(childSessionId, type, !alreadyAttached, waiting));
  };
}

/** The Network.* events; `fetchLater` bounds and tracks the body and postData requests they start. */
function networkHandlers(
  collector: HarCollector,
  send: CdpSender,
  fetchLater: (promise: Promise<unknown>) => void,
): Record<string, EventHandler> {
  return {
    "Network.requestWillBeSent": (sessionId, params) => {
      const { entry, needsPostData } = collector.onRequestWillBeSent(sessionId, params as CdpRequestWillBeSent);
      if (!entry || !needsPostData) return;
      fetchLater(
        send("Network.getRequestPostData", { requestId: params.requestId }, sessionId).then((res) => {
          if (typeof res?.postData === "string") collector.setPostData(entry, res.postData);
        }),
      );
    },
    "Network.requestWillBeSentExtraInfo": (sessionId, params) => {
      collector.onRequestWillBeSentExtraInfo(sessionId, params as CdpRequestExtraInfo);
    },
    "Network.responseReceived": (sessionId, params) => {
      collector.onResponseReceived(sessionId, params as CdpResponseReceived);
    },
    "Network.responseReceivedExtraInfo": (sessionId, params) => {
      collector.onResponseReceivedExtraInfo(sessionId, params as CdpResponseExtraInfo);
    },
    "Network.loadingFinished": (sessionId, params) => {
      const { entry, shouldFetchBody } = collector.onLoadingFinished(sessionId, params as CdpLoadingFinished);
      if (!entry || !shouldFetchBody) return;
      fetchLater(
        send("Network.getResponseBody", { requestId: params.requestId }, sessionId).then((res) => {
          if (typeof res?.body === "string") collector.setResponseBody(entry, res.body, Boolean(res.base64Encoded));
        }),
      );
    },
    "Network.loadingFailed": (sessionId, params) => {
      collector.onLoadingFailed(sessionId, params as CdpLoadingFailed);
    },
  };
}

/** Turns auto-attach on and enables Network on the pages and iframes that already exist. */
async function attachTargets(send: CdpSender, attachedTargets: Set<string>): Promise<void> {
  // Pause newly created targets until Network.enable finishes, then release via Runtime.runIfWaitingForDebugger.
  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  const targets = (await send("Target.getTargets")) as {
    targetInfos?: { targetId: string; type: string }[];
  };
  for (const info of targets?.targetInfos ?? []) {
    if (!isRecorded(info.type) || attachedTargets.has(info.targetId)) continue;
    attachedTargets.add(info.targetId);
    const attached = (await send("Target.attachToTarget", { targetId: info.targetId, flatten: true }).catch(
      () => null,
    )) as { sessionId?: string } | null;
    if (attached?.sessionId) {
      await enableTarget(send, attached.sessionId, info.type);
    }
  }
}

export function createHarEventHandler(
  collector: HarCollector,
  send: CdpSender,
  options: { bodyTimeoutMs?: number } = {},
): {
  onEvent: (message: CdpMessage) => void;
  attachExistingTargets: () => Promise<void>;
  waitForInflight: (timeoutMs: number) => Promise<void>;
} {
  const attachedTargets = new Set<string>();
  const { track, wait } = inflightTracker();
  const bodyTimeoutMs = options.bodyTimeoutMs ?? BODY_TIMEOUT_MS;

  const handlers: Record<string, EventHandler> = {
    "Target.attachedToTarget": targetHandler(send, attachedTargets, track, bodyTimeoutMs),
    ...networkHandlers(collector, send, (promise) => track(withTimeout(promise, bodyTimeoutMs))),
  };

  const onEvent = (message: CdpMessage): void => {
    if (!message.method || !message.params) return;
    const handler = Object.hasOwn(handlers, message.method) ? handlers[message.method] : null;
    handler?.(message.sessionId ?? "", message.params);
  };

  return { onEvent, attachExistingTargets: () => attachTargets(send, attachedTargets), waitForInflight: wait };
}
