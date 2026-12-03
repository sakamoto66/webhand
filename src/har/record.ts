/** One request while it is collected: how its HAR entry is made from CDP params and filled in as events arrive. */

import {
  buildPostData,
  extractResponseCookies,
  findHeader,
  formatProtocol,
  mergeHeaders,
  normalizeHeaders,
  parseQueryString,
  parseRequestCookies,
  resolveRedirectUrl,
} from "./http.ts";
import type { CdpRequestWillBeSent, CdpResponse, CdpResponseExtraInfo, HarEntry, HarHeader } from "./types.ts";

export interface ActiveRecord {
  entry: HarEntry;
  startTimestamp: number;
  hasReqExtra: boolean;
  hasResExtra: boolean;
  hasResponse: boolean;
}

/** A new entry for a request, with an empty response. `headers` are the request headers merged with any extra info. */
export function newEntry(params: CdpRequestWillBeSent, headers: HarHeader[]): HarEntry {
  const startedDateTime =
    typeof params.wallTime === "number" && Number.isFinite(params.wallTime)
      ? new Date(params.wallTime * 1000).toISOString()
      : new Date().toISOString();

  const postData = params.request.postData !== undefined ? buildPostData(params.request.postData, headers) : undefined;

  return {
    startedDateTime,
    time: 0,
    request: {
      method: params.request.method,
      url: params.request.url,
      httpVersion: "HTTP/1.1",
      cookies: parseRequestCookies(headers),
      headers,
      queryString: parseQueryString(params.request.url),
      ...(postData ? { postData } : {}),
      headersSize: -1,
      bodySize: postData ? Buffer.byteLength(postData.text, "utf8") : -1,
    },
    response: {
      status: 0,
      statusText: "",
      httpVersion: "HTTP/1.1",
      cookies: [],
      headers: [],
      content: { size: 0, mimeType: "" },
      redirectURL: "",
      headersSize: -1,
      bodySize: -1,
    },
    cache: {},
    timings: { send: -1, wait: -1, receive: 0 },
  };
}

/** Sets the entry's time from its start to a CDP timestamp (seconds). */
export function setElapsed(record: ActiveRecord, endTimestamp: number): void {
  const elapsed = Math.max(0, Math.round((endTimestamp - record.startTimestamp) * 1000 * 1000) / 1000);
  record.entry.time = elapsed;
  record.entry.timings.receive = elapsed;
}

function updateResponseHeaders(record: ActiveRecord, rawHeaders?: Record<string, string>, forceRedirect = false): void {
  const headers = mergeHeaders(record.entry.response.headers, normalizeHeaders(rawHeaders));
  record.entry.response.headers = headers;
  record.entry.response.cookies = extractResponseCookies(headers);
  if (!record.entry.response.content.mimeType) {
    record.entry.response.content.mimeType = findHeader(headers, "content-type") ?? "";
  }
  const status = record.entry.response.status;
  if (status >= 300 && status < 400 && (forceRedirect || !record.entry.response.redirectURL)) {
    record.entry.response.redirectURL = resolveRedirectUrl(findHeader(headers, "location"), record.entry.request.url);
  }
}

export function applyResponse(record: ActiveRecord, response: CdpResponse): void {
  record.entry.response.status = response.status ?? record.entry.response.status;
  record.entry.response.statusText = response.statusText ?? record.entry.response.statusText;
  record.entry.response.httpVersion = formatProtocol(response.protocol);
  if (response.mimeType) record.entry.response.content.mimeType = response.mimeType;
  updateResponseHeaders(record, response.headers, true);
  record.hasResponse = true;
}

export function applyResponseExtra(record: ActiveRecord, extra: CdpResponseExtraInfo): void {
  if (extra.statusCode && record.entry.response.status === 0) {
    record.entry.response.status = extra.statusCode;
  }
  updateResponseHeaders(record, extra.headers);
  record.hasResExtra = true;
}
