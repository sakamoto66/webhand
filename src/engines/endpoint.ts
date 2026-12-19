/** Checks the address of a CDP endpoint named in browsers.json or given by a browser API. */

import { SessionError } from "../core/errors.ts";

const VALID_CDP_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:"]);

/** The message never repeats the address: it may hold a key. */
export function validateEndpointUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SessionError(`${label} expected a valid CDP URL (http/https/ws/wss)`);
  }
  if (!VALID_CDP_PROTOCOLS.has(parsed.protocol)) {
    throw new SessionError(`${label} expected an http/https/ws/wss CDP URL`);
  }
  return parsed.toString();
}
