/** What `start` and `query` decide from their options before anything is opened: the target, and the first plan. */

import type { Viewport } from "../browser/index.ts";
import { resolveViewport } from "../browser/index.ts";
import type { Plan, Step, Value } from "../core/types.ts";
import { resolveChromeHost } from "../engines/chrome.ts";
import { chooseEngine, enforcingAdvice, engineFor, engineList } from "../engines/index.ts";
import type { Engine } from "../engines/types.ts";
import { hostAllowed, parseAllow } from "../explore.ts";
import * as auth from "../storage/auth.ts";
import * as batch from "../storage/batch.ts";
import * as runbook from "../storage/runbook/index.ts";
import * as session from "../storage/session.ts";
import { CliExit } from "./context.ts";
import type { HostPlan } from "./host-plan.ts";
import { mergeValues, parseFiles, parseSteps, parseValues } from "./shared.ts";

/** What starting a session reads, by the option names of `start`. `query` fills it itself. */
export interface StartSessionOptions {
  goal: string | null;
  url: string | null;
  step: string[];
  value: string[];
  file: string[];
  download_dir: string | null;
  har: string | null;
  read_only: boolean;
  allow_control: string[];
  explore: boolean;
  allow_domain: string[];
  max_total_actions: number | null;
  service: string | null;
  runbook: string | null;
  batch: string | null;
  param: string[];
  allow_draft: boolean;
  focus: string[];
  skip: string[];
  read: string[];
  compare: string | null;
  collect: string | null;
  more: string | null;
  expect: string[];
  recover: boolean;
  session: string;
  auth: string | null;
  engine: string;
  headed: boolean;
  max_attempts: number;
  max_actions: number;
  max_decisions: number;
  /** `--stage` and `--requirement`, only logged. */
  host_plan?: HostPlan | null;
}

/** What `start` resolves from its arguments before anything is opened. */
export interface StartTarget {
  book: runbook.Runbook | null;
  service: runbook.ServiceInfo | null;
  serviceName: string | null;
  /** The saved profile, or null for a new session. */
  profile: string | null;
  /** Where Chrome runs ('linux' or 'windows'). */
  chrome: "linux" | "windows";
  engine: Engine;
  login: auth.SavedLogin | null;
  batchRow: batch.ResolvedBatchRow | null;
  resolvedParams: Record<string, string>;
  viewport: Viewport;
}

/** The runbook, service, saved login, engine and Chrome the arguments ask for. Nothing is opened. */
export function resolveTarget(args: StartSessionOptions): StartTarget {
  let book: runbook.Runbook | null = null;
  let batchRow: batch.ResolvedBatchRow | null = null;
  let resolvedParams: Record<string, string> = {};
  if (args.batch) {
    const { id, row } = batch.parseBatchSpec(args.batch);
    batchRow = batch.resolveBatchRow(id, row);
    resolvedParams = { ...batchRow.params, ...runbook.parseValues(args.param) };
    book = runbook.load(batchRow.state.runbook, resolvedParams);
    if (book.status !== "approved" && !batchRow.state.allow_draft && !args.allow_draft) {
      throw new CliExit(
        `Runbook ${batchRow.state.runbook} is a draft. Trial it with --allow-draft, then get it approved`,
      );
    }
  } else if (args.runbook) {
    resolvedParams = runbook.parseValues(args.param);
    book = runbook.load(args.runbook, resolvedParams);
    if (book.status !== "approved" && !args.allow_draft) {
      throw new CliExit(`Runbook ${args.runbook} is a draft. Trial it with --allow-draft, then get it approved`);
    }
  }
  const serviceName = args.service || (book ? book.service : null);
  const service = serviceName ? runbook.loadService(serviceName) : null;
  const profile = session.parseSession(args.session);
  const login = args.auth ? loadLogin(args.auth, profile) : null;
  const engineId = chooseEngine(args.engine, { headed: args.headed, profile });
  const engine = engineFor(engineId);
  const chrome = resolveChromeHost(engine.id);
  checkExplore(args, profile, engine, chrome);
  if ((args.download_dir || args.file.length) && !engine.capabilities.localFiles) {
    const engines = engineList("localFiles", { serial: true });
    throw new CliExit(`--file and --download-dir need a local Chrome (--engine ${engines})`);
  }
  if (args.har && !engine.capabilities.har) {
    throw new CliExit(`--har needs Chrome or headless-shell (--engine ${engineList("har", { serial: true })})`);
  }
  if (args.download_dir && chrome !== "linux") {
    const engines = engineList("localFiles", { except: "chrome:windows" });
    throw new CliExit(
      `--download-dir needs Linux Chrome (--engine ${engines}): the Windows Chrome cannot save to its paths`,
    );
  }
  const viewport = resolveViewport(service?.viewport);
  return { book, service, serviceName, profile, chrome, engine, login, batchRow, resolvedParams, viewport };
}

/**
 * Exploring stays in a test environment: a new session on a local Chrome, with the hosts it may visit named, and a
 * limit on actions in all. A saved profile (profile:NAME) is never used; a login saved by `auth save` (--auth) may be,
 * for a test account, and a file may be attached.
 */
function checkExplore(args: StartSessionOptions, profile: string | null, engine: Engine, chrome: string): void {
  if (!args.explore) {
    if (args.allow_domain.length || args.max_total_actions != null) {
      throw new CliExit("--allow-domain and --max-total-actions are for --explore");
    }
    return;
  }
  if (profile) {
    throw new CliExit(
      "--explore does not use a saved profile (profile:NAME). Start from a test account's login: --auth NAME",
    );
  }
  if (args.read_only) throw new CliExit("--explore and --read-only are different postures: use one");
  if (!engine.capabilities.explore || chrome !== "linux") {
    throw new CliExit(`--explore needs a local Linux Chrome (--engine ${engineList("explore")})`);
  }
  if (args.max_total_actions == null || args.max_total_actions < 1) {
    throw new CliExit("--explore needs --max-total-actions N: how many actions the whole session may take");
  }
  exploreRule(args);
}

/** The session's explore rule from the arguments. */
export function exploreRule(args: StartSessionOptions): { allow: string[]; max_total: number } {
  // checkExplore has refused an exploring start without a total.
  return { allow: parseAllow(args.allow_domain), max_total: args.max_total_actions as number };
}

/** The saved login --auth names. It is for a new session: a saved profile already keeps its own sign-in. */
function loadLogin(name: string, profile: string | null): auth.SavedLogin {
  if (profile) throw new CliExit("--auth is for a new session: a saved profile already keeps its own sign-in");
  auth.checkName(name);
  if (!auth.exists(name)) {
    const known = auth.names();
    throw new CliExit(
      `No saved login ${name}. Saved: ${known.length ? known.join(", ") : "(none)"}. Save one with: webhand auth save NAME`,
    );
  }
  return auth.load(name);
}

/** The goal, start URL, steps and values for the run, checked before a browser is started. */
export function planStart(
  args: StartSessionOptions,
  target: StartTarget,
): { plan: Plan; goal: string; url: string; values: Value[] } {
  const { book, service } = target;
  const goal: string | null = args.goal || (book ? book.goal : null);
  const url: string | null = args.url || (book ? book.start_url : null);
  if (!(goal && url)) throw new CliExit("Give --runbook, or both --goal and --url");
  let steps: Step[] = [];
  if (args.step.length) steps = parseSteps(args.step);
  else if (book) steps = book.steps;
  let values = parseValues(args.value);
  const files = parseFiles(args.file);
  if (book) {
    // Runbook parameters (including batch row params) are Claude's values too, unless Claude labelled them itself.
    const params = Object.entries(target.resolvedParams).map(([label, value]) => ({ label, value }));
    values = mergeValues(params, values);
  }
  if (args.explore && !hostAllowed(url, exploreRule(args).allow)) {
    throw new CliExit("The start URL is outside --allow-domain: exploring only visits the hosts it was given");
  }
  if (!args.explore && service?.allowed_domains?.length && !hostAllowed(url, service.allowed_domains)) {
    throw new CliExit(
      `The start URL is outside service ${service.service}'s allowed_domains (${service.allowed_domains.join(", ")})`,
    );
  }
  if (!args.explore && service?.allowed_domains?.length && !target.engine.capabilities.allowedDomains) {
    throw new CliExit(
      `${target.engine.label} cannot enforce service ${service.service}'s allowed_domains. ${enforcingAdvice()}`,
    );
  }
  if (args.allow_control.length && !args.read_only) throw new CliExit("--allow-control needs --read-only");
  if (args.read_only && steps.some((step) => step.actor === "human")) {
    throw new CliExit("A read-only session has no [person] steps: start from a saved login (--auth or profile:NAME)");
  }
  if (args.read_only && files.length) throw new CliExit("A read-only session cannot upload files");
  if (steps.some((step) => step.actor === "human") && !args.headed) {
    throw new CliExit("This plan has [person] steps. Add --headed so the person can see the window");
  }
  if (!process.env.TYPESAFE_API_KEY) {
    throw new CliExit("TYPESAFE_API_KEY is not set. Set it as an environment variable");
  }
  const recover = Boolean(args.recover || process.env.WEBHAND_RECOVER === "1");
  const expects = (args.expect ?? []).map((c: string) => c.trim()).filter(Boolean);
  const plan: Plan = {
    goal,
    steps,
    values,
    ...(files.length ? { files } : {}),
    notes: [],
    attempt: 1,
    service: service ? { description: service.description, facts: service.facts } : null,
    ...(args.compare ? { compare: args.compare } : {}),
    ...(args.collect ? { collect: args.collect } : {}),
    ...(args.more ? { more: args.more } : {}),
    ...(expects.length ? { expects } : {}),
    ...(recover ? { recover: true } : {}),
  };
  if (plan.compare && plan.collect) throw new CliExit("Use --compare or --collect, not both");
  if (plan.more && !plan.compare && !plan.collect) throw new CliExit("--more needs --compare or --collect");
  return { plan, goal, url, values };
}
