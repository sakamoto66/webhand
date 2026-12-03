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

/** Which session the commands that follow work on. Several can run at once, each with its own Chrome and state. */
export function use(id: string = DEFAULT_ID): void {
  if (!ID_PATTERN.test(id))
    throw new SessionError(`Expected --id of letters, digits, - or _ (up to 40), got ${quote(id)}`);
  currentId = id;
}

export function id(): string {
  return currentId;
}

/** The default session keeps the file names it always had. */
export function file(stem: string, extension = ""): string {
  return join(home(), currentId === DEFAULT_ID ? `${stem}${extension}` : `${stem}-${currentId}${extension}`);
}

/** Where the tab the run is on is kept between commands. */
export function tabPath(): string {
  return file("tab");
}
