/** Shared viewport configuration: default (1280x720), WIZ_BROWSER_VIEWPORT env var, and per-service overrides. */

import { SessionError } from "../core/errors.ts";

export interface Viewport {
  width: number;
  height: number;
}

/** Universal default viewport shared across Chrome, headless-shell, Lightpanda, Obscura, and Browser Run. */
export const DEFAULT_VIEWPORT: Readonly<Viewport> = { width: 1280, height: 720 };

const MIN_VIEWPORT = 200;
const MAX_VIEWPORT = 8192;
const VIEWPORT_PATTERN = /^\s*(\d+)\s*[xX]\s*(\d+)\s*$/u;

function validateDimensions(
  width: number,
  height: number,
  source: string,
  wrapError: (msg: string) => Error,
): Viewport {
  if (!Number.isInteger(width) || !Number.isInteger(height)) {
    throw wrapError(`${source} width and height must be integers`);
  }
  if (width < MIN_VIEWPORT || width > MAX_VIEWPORT || height < MIN_VIEWPORT || height > MAX_VIEWPORT) {
    throw wrapError(`${source} width and height must be between ${MIN_VIEWPORT} and ${MAX_VIEWPORT}`);
  }
  return { width, height };
}

/** Parses a viewport given as "WIDTHxHEIGHT" or { width, height }. */
export function parseViewport(
  raw: unknown,
  source: string,
  wrapError: (message: string) => Error = (message) => new SessionError(message),
): Viewport {
  if (typeof raw === "string") {
    const match = VIEWPORT_PATTERN.exec(raw);
    if (!match) {
      throw wrapError(`${source} must be formatted as WIDTHxHEIGHT (e.g. 1280x720)`);
    }
    return validateDimensions(Number.parseInt(match[1], 10), Number.parseInt(match[2], 10), source, wrapError);
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const doc = raw as Record<string, unknown>;
    if (typeof doc.width === "number" && typeof doc.height === "number") {
      return validateDimensions(doc.width, doc.height, source, wrapError);
    }
  }
  throw wrapError(`${source} must be "WIDTHxHEIGHT" or { width, height }`);
}

/** Viewport from WIZ_BROWSER_VIEWPORT ("WIDTHxHEIGHT"), or null when unset. */
export function envViewport(): Viewport | null {
  const raw = process.env.WIZ_BROWSER_VIEWPORT?.trim();
  if (!raw) return null;
  return parseViewport(raw, "WIZ_BROWSER_VIEWPORT");
}

/** Resolves the effective viewport: service override > WIZ_BROWSER_VIEWPORT > DEFAULT_VIEWPORT. */
export function resolveViewport(serviceViewport?: Viewport | null): Viewport {
  const fromEnv = envViewport();
  if (serviceViewport) return { width: serviceViewport.width, height: serviceViewport.height };
  if (fromEnv) return fromEnv;
  return { ...DEFAULT_VIEWPORT };
}

/** Formats a viewport as "WIDTHxHEIGHT". */
export function formatViewport(viewport: Viewport): string {
  return `${viewport.width}x${viewport.height}`;
}
