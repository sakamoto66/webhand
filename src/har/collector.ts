/** Stateful CDP Network.* event collector that builds a HAR 1.2 document. */

import { packageVersion, writeFileAtomic } from "../core/fs.ts";
import {
  buildPostData,
  isHttpUrl,
  MAX_BODY_BYTES,
  mergeHeaders,
  normalizeHeaders,
  parseRequestCookies,
  shouldCaptureBody,
} from "./http.ts";
import { type ActiveRecord, applyResponse, applyResponseExtra, newEntry, setElapsed } from "./record.ts";
import type {
  CdpLoadingFailed,
  CdpLoadingFinished,
  CdpRequestExtraInfo,
  CdpRequestWillBeSent,
  CdpResponseExtraInfo,
  CdpResponseReceived,
  HarDocument,
  HarEntry,
  HarHeader,
} from "./types.ts";

/** Collects CDP Network.* events from one or more sessions and builds a HAR 1.2 document. */
export class HarCollector {
  private readonly entries: HarEntry[] = [];
  private readonly active = new Map<string, ActiveRecord>();
  /** FIFO queue of finalized redirect hops per requestId still waiting for responseReceivedExtraInfo. */
  private readonly pendingRedirects = new Map<string, ActiveRecord[]>();
  private readonly pendingReqExtra = new Map<string, HarHeader[][]>();
  private readonly pendingResExtra = new Map<string, CdpResponseExtraInfo[]>();
  private readonly browser?: { name: string; version: string };
  private readonly creatorVersion: string;

  constructor(options: { browser?: { name: string; version: string }; version?: string } = {}) {
    this.browser = options.browser;
    this.creatorVersion = options.version ?? packageVersion();
  }

  get count(): number {
    return this.entries.length;
  }

  private key(sessionId: string, requestId: string): string {
    return `${sessionId}:${requestId}`;
  }

  private takeMatchingRedirect(
    key: string,
    record: ActiveRecord | undefined,
    statusCode: number | undefined,
  ): ActiveRecord | null {
    const hops = this.pendingRedirects.get(key);
    if (!hops?.length) return null;
    // Prefer an exact status match when it differs from the current hop (e.g., late 301/302 after 200).
    let index = -1;
    if (statusCode != null && (!record?.hasResponse || statusCode !== record.entry.response.status)) {
      index = hops.findIndex((hop) => hop.entry.response.status === statusCode);
    }
    if (index < 0 && !record?.hasResponse) index = 0;
    if (index < 0) return null;
    const [matched] = hops.splice(index, 1);
    if (!hops.length) this.pendingRedirects.delete(key);
    return matched;
  }

  private finalizeRedirect(key: string, previous: ActiveRecord, params: CdpRequestWillBeSent): void {
    if (params.redirectResponse) {
      applyResponse(previous, params.redirectResponse);
      const queuedRes = this.pendingResExtra.get(key)?.shift();
      if (queuedRes) applyResponseExtra(previous, queuedRes);
      setElapsed(previous, params.timestamp);
      if (!previous.hasResExtra) {
        const hops = this.pendingRedirects.get(key) ?? [];
        hops.push(previous);
        this.pendingRedirects.set(key, hops);
      }
    }
    this.active.delete(key);
  }

  onRequestWillBeSent(
    sessionId: string,
    params: CdpRequestWillBeSent,
  ): { entry: HarEntry | null; needsPostData: boolean } {
    const key = this.key(sessionId, params.requestId);
    const previous = this.active.get(key);
    if (previous) this.finalizeRedirect(key, previous, params);

    if (!isHttpUrl(params.request.url)) {
      return { entry: null, needsPostData: false };
    }

    let headers = normalizeHeaders(params.request.headers);
    const queuedReq = this.pendingReqExtra.get(key)?.shift();
    if (queuedReq) headers = mergeHeaders(headers, queuedReq);

    const entry = newEntry(params, headers);

    const record: ActiveRecord = {
      entry,
      startTimestamp: params.timestamp,
      hasReqExtra: Boolean(queuedReq),
      hasResExtra: false,
      hasResponse: false,
    };
    this.entries.push(entry);
    this.active.set(key, record);
    return {
      entry,
      needsPostData: Boolean(params.request.hasPostData && params.request.postData === undefined),
    };
  }

  onRequestWillBeSentExtraInfo(sessionId: string, params: CdpRequestExtraInfo): void {
    const extra = normalizeHeaders(params.headers);
    if (!extra.length) return;
    const key = this.key(sessionId, params.requestId);
    const record = this.active.get(key);
    if (record && !record.hasReqExtra) {
      record.entry.request.headers = mergeHeaders(record.entry.request.headers, extra);
      record.entry.request.cookies = parseRequestCookies(record.entry.request.headers);
      if (record.entry.request.postData && !record.entry.request.postData.mimeType) {
        record.entry.request.postData = buildPostData(record.entry.request.postData.text, record.entry.request.headers);
      }
      record.hasReqExtra = true;
      return;
    }
    const queue = this.pendingReqExtra.get(key) ?? [];
    queue.push(extra);
    this.pendingReqExtra.set(key, queue);
  }

  onResponseReceived(sessionId: string, params: CdpResponseReceived): void {
    const key = this.key(sessionId, params.requestId);
    const record = this.active.get(key);
    if (!record) return;
    applyResponse(record, params.response);
    if (!record.hasResExtra) {
      const queued = this.pendingResExtra.get(key)?.shift();
      if (queued) applyResponseExtra(record, queued);
    }
    record.entry.request.httpVersion = record.entry.response.httpVersion;
  }

  onResponseReceivedExtraInfo(sessionId: string, params: CdpResponseExtraInfo): void {
    const key = this.key(sessionId, params.requestId);
    const record = this.active.get(key);
    const redirect = this.takeMatchingRedirect(key, record, params.statusCode);
    if (redirect) {
      applyResponseExtra(redirect, params);
      return;
    }
    if (record && !record.hasResExtra) {
      applyResponseExtra(record, params);
      return;
    }
    const queue = this.pendingResExtra.get(key) ?? [];
    queue.push(params);
    this.pendingResExtra.set(key, queue);
  }

  onLoadingFinished(
    sessionId: string,
    params: CdpLoadingFinished,
  ): { entry: HarEntry | null; shouldFetchBody: boolean } {
    const key = this.key(sessionId, params.requestId);
    const record = this.active.get(key);
    if (!record) return { entry: null, shouldFetchBody: false };
    setElapsed(record, params.timestamp);
    if (typeof params.encodedDataLength === "number") {
      record.entry.response.bodySize = params.encodedDataLength;
      if (record.entry.response.content.size === 0) {
        record.entry.response.content.size = params.encodedDataLength;
      }
    }
    this.active.delete(key);
    this.pendingReqExtra.delete(key);
    this.pendingResExtra.delete(key);
    const fetchBody =
      record.entry.response.status !== 204 &&
      record.entry.response.status !== 304 &&
      shouldCaptureBody(record.entry.request.url, record.entry.response.content.mimeType, params.encodedDataLength);
    return { entry: record.entry, shouldFetchBody: fetchBody };
  }

  onLoadingFailed(sessionId: string, params: CdpLoadingFailed): void {
    const key = this.key(sessionId, params.requestId);
    const record = this.active.get(key);
    if (!record) return;
    setElapsed(record, params.timestamp);
    this.active.delete(key);
    this.pendingRedirects.delete(key);
    this.pendingReqExtra.delete(key);
    this.pendingResExtra.delete(key);
  }

  setPostData(entry: HarEntry, postData: string): void {
    entry.request.postData = buildPostData(postData, entry.request.headers);
    entry.request.bodySize = Buffer.byteLength(postData, "utf8");
  }

  setResponseBody(entry: HarEntry, body: string, base64Encoded = false): void {
    const bytes = Buffer.byteLength(body, base64Encoded ? "base64" : "utf8");
    if (bytes > MAX_BODY_BYTES) return;
    entry.response.content.size = bytes;
    entry.response.content.text = body;
    if (base64Encoded) entry.response.content.encoding = "base64";
  }

  toHar(): HarDocument {
    return {
      log: {
        version: "1.2",
        creator: { name: "wiz-browser", version: this.creatorVersion },
        ...(this.browser ? { browser: this.browser } : {}),
        entries: this.entries,
      },
    };
  }
}

/** Writes a compact HAR 1.2 document atomically with owner-only permissions (0600). */
export function writeHarAtomic(path: string, document: HarDocument): void {
  writeFileAtomic(path, `${JSON.stringify(document)}\n`, { mode: 0o600 });
}
