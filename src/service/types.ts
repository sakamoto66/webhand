/**
 * Shared typed contracts for webhand v2's 7 core verbs.
 * Both the MCP server (`src/mcp/`) and the 9-command CLI (`src/commands/`) call directly into `src/service/`.
 */

import type { ConsoleEntry, NetworkEntry } from "../browser/index.ts";
import type { Format as ExtractFormat, Kind as ExtractKind, Rows as ExtractRows } from "../extract/index.ts";
import type { Playbook, PlaybookMode, PlaybookScope } from "../storage/playbook.ts";

export type SessionMode = "normal" | "read_only" | "explore";

interface ListModeSpec {
  kind: "compare" | "collect";
  criterion: string;
  more?: string;
}

export interface DoInput {
  goal?: string;
  url?: string;
  values?: Record<string, string>;
  files?: Record<string, string>;
  steps?: string[];
  playbook?: string;
  params?: Record<string, string>;
  allow_draft?: boolean;
  mode?: SessionMode;
  allow_domains?: string[];
  allow_controls?: string[];
  expect?: string[];
  list_mode?: ListModeSpec;
  focus?: string[];
  skip?: string[];
  read?: string[];
  recover?: boolean;
  max_actions?: number;
  max_total_actions?: number;
  download_dir?: string;
  har?: string;
  session?: string;
  profile?: string;
  auth?: string;
  headed?: boolean;
  engine?: string;
  chrome?: string;
  note?: string;
  restart?: boolean;
  human_done?: boolean;
  close?: boolean;
}

export type DoStatus =
  | "done"
  | "needs_value"
  | "needs_human"
  | "escalate"
  | "stuck"
  | "blocked"
  | "read_only"
  | "uncertain"
  | "budget"
  | "jev_failed"
  | "error";

export interface DoResult {
  status: DoStatus;
  session: string;
  url: string;
  title: string;
  attempt: number;
  actions: string[];
  text?: string;
  elements?: string[];
  needs?: {
    why?: string;
    field?: Record<string, unknown>;
  };
  compared?: Record<string, unknown>;
  collected?: Record<string, unknown>;
  matched_playbook?: string;
  signals_count?: number;
  closed?: boolean;
  log?: string;
  exit_code?: number;
}

export type ReadMode = "summary" | "elements" | "extract" | "drilldown" | "visual";

export interface ReadInput {
  session?: string;
  mode?: ReadMode;
  /** Filter elements by keyword/role (mode="elements", Claude in Chrome `find` equivalent). */
  query?: string;
  all?: boolean;
  read_kinds?: string[];
  /** mode="extract" options */
  kind?: ExtractKind;
  within?: string;
  columns?: string[];
  table?: number;
  rows?: ExtractRows;
  expect_count?: number;
  format?: ExtractFormat;
  out?: string;
  /** mode="drilldown" options */
  match?: string;
  link_text?: string;
  fields?: string[];
  max_items?: number;
  more?: string;
  /** mode="visual" options */
  question?: string;
  choices?: string[];
}

export interface ReadResult {
  session: string;
  url: string;
  title: string;
  mode: ReadMode;
  text?: string;
  regions?: string[];
  elements?: string[];
  total_elements?: number;
  extraction?: {
    result: string;
    count: number;
    columns: string[];
    missing_columns: string[];
    notes: string[];
    formatted?: string;
    records?: Record<string, string>[];
    out?: string;
  };
  drilldown?: {
    matched: number;
    visited: number;
    items: unknown[];
    notes: string[];
  };
  visual?: {
    answer: boolean | string;
    confidence: number;
    noul?: number;
  };
  exit_code?: number;
}

export type ActKind = "navigate" | "click" | "fill" | "select" | "scroll" | "press" | "wait" | "upload" | "tab";

export interface ActInput {
  session?: string;
  action: ActKind;
  target?: string;
  /** Locate and act via Jev Vision `box` instead of DOM index. */
  visual_target?: string;
  text?: string;
  url?: string;
  direction?: "down" | "up";
  key?: string;
  file?: string;
  tab?: number;
  /** Hand control straight back to Jev (`browser_do`) after this action. */
  resume?: boolean;
}

export interface ActResult {
  session: string;
  ok: boolean;
  stale?: boolean;
  uncertain?: boolean;
  action_summary: string;
  url: string;
  title: string;
  text?: string;
  elements?: string[];
  resumed?: DoResult;
  exit_code?: number;
}

export interface VerifyInput {
  session?: string;
  checks?: string[];
  playbook?: string;
  params?: Record<string, string>;
  allow_draft?: boolean;
  production?: boolean;
  read_whole?: boolean;
}

export interface CheckItemResult {
  check: string;
  verdict: "PASS" | "FAIL" | "INCONCLUSIVE";
  evidence: string;
  previous?: "PASS" | "FAIL" | "INCONCLUSIVE";
  regression?: "NEW FAIL" | "STILL FAILING" | "RECOVERED" | "PASS" | "INCONCLUSIVE" | "CHANGED";
}

export interface VerifyResult {
  session: string;
  url: string;
  overall: "ACCEPT" | "REJECT" | "NOT CONFIRMED" | "NO REGRESSION" | "REGRESSION";
  items: CheckItemResult[];
  playbook?: string;
  exit_code?: number;
}

export type InspectWhat = "tabs" | "console" | "network" | "findings" | "downloads";

export interface InspectInput {
  session?: string;
  what: InspectWhat;
  tab_action?: "list" | "switch" | "new" | "close";
  tab_index?: number;
  url?: string;
  filter?: string;
}

export interface InspectResult {
  session: string;
  what: InspectWhat;
  tabs?: { index: number; active: boolean; url: string; title: string }[];
  console?: ConsoleEntry[];
  network?: NetworkEntry[];
  findings?: unknown[];
  downloads?: { name: string; bytes: number }[];
  note?: string;
  exit_code?: number;
}

export type PlaybookAction = "list" | "get" | "save" | "approve" | "record" | "memory";

export interface PlaybookInput {
  action: PlaybookAction;
  id?: string;
  session?: string;
  scope?: PlaybookScope;
  /** save options */
  from_session?: boolean;
  title?: string;
  start_url?: string;
  domains?: string[];
  mode?: PlaybookMode;
  facts?: string[];
  params?: Record<string, string>;
  steps?: string[];
  checks?: string[];
  /** record options */
  url?: string;
  profile?: string;
  chrome?: string;
  /** memory options */
  host?: string;
  clear?: boolean;
}

export interface PlaybookResult {
  action: PlaybookAction;
  playbooks?: Array<{
    id: string;
    title: string;
    status: string;
    mode: string;
    domains: string[];
    params: string[];
    checks: number;
    scope: string;
  }>;
  playbook?: Playbook;
  memory?: {
    hosts?: { host: string; pages: number; operations: number; worked: number }[];
    host?: string;
    lines?: string[];
    removed?: number;
  };
  record_log?: string;
  note?: string;
}

export type SessionAction =
  | "close"
  | "list"
  | "profile_login"
  | "profile_list"
  | "profile_delete"
  | "auth_save"
  | "auth_list"
  | "auth_delete";

export interface SessionInput {
  action: SessionAction;
  session?: string;
  status?: "done" | "blocked" | "budget" | "error" | "abandoned";
  reason?: string;
  name?: string;
  url?: string;
  chrome?: string;
}

export interface SessionResult {
  action: SessionAction;
  session?: string;
  status?: string;
  attempts?: number;
  log?: string;
  verified?: unknown;
  sessions?: Array<{ id: string; url: string; goal: string; attempt: number }>;
  profiles?: string[];
  auths?: string[];
  note?: string;
}
