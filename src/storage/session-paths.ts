/**
 * Where the current session's files are. A leaf module, so that browser/ can find them without importing session.ts,
 * which imports the browser through engines/.
 */

import { join } from "node:path";
import { SessionError } from "../core/errors.ts";
import { quote } from "../core/format.ts";
import * as workspace from "../core/workspace.ts";

export function home(): string {
  return workspace.stateHome();
}

export const DEFAULT_ID = "default";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
let currentId = DEFAULT_ID;

function validateId(sessionId: string): string {
  if (!ID_PATTERN.test(sessionId))
    throw new SessionError(`Expected --id of letters, digits, - or _ (up to 40), got ${quote(sessionId)}`);
  return sessionId;
}

/** Which session the commands that follow work on. Several can run at once, each with its own Chrome and state. */
export function use(id: string = DEFAULT_ID): void {
  currentId = validateId(id);
}

export function id(): string {
  return currentId;
}

/** Path for a session-scoped file without mutating global `currentId`. */
export function fileFor(sessionId: string, stem: string, extension = ""): string {
  const valid = validateId(sessionId);
  return join(home(), valid === DEFAULT_ID ? `${stem}${extension}` : `${stem}-${valid}${extension}`);
}

/** The default session keeps the file names it always had. */
export function file(stem: string, extension = ""): string {
  return fileFor(currentId, stem, extension);
}

/** Where the tab a given session is on is kept between commands. */
export function tabPathFor(sessionId: string): string {
  return fileFor(sessionId, "tab");
}

/** Where the tab the run is on is kept between commands. */
export function tabPath(): string {
  return tabPathFor(currentId);
}
