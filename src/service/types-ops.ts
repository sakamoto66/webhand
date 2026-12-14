/** Typed contracts for verify, inspect, playbook, and session service operations. */

import type { ConsoleEntry, NetworkEntry } from "../browser/index.ts";
import type { Playbook, PlaybookMode, PlaybookScope } from "../storage/playbook.ts";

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
