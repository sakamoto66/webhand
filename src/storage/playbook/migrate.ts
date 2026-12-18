/** Detection and non-destructive migration of 0.x `services/` folders into unified `playbooks/`. */

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { writeFileAtomic } from "../../core/fs.ts";
import * as workspace from "../../core/workspace.ts";
import {
  assertScopeAllowsLocations,
  inferHostsFromUrls,
  type PlaybookMode,
  type PlaybookScope,
  type PlaybookSpec,
  type PlaybookStatus,
  type SiteLogin,
  type SitePage,
  type SiteSpec,
  serializePlaybook,
  serializeSite,
  validatePlaybookId,
  validateSiteId,
} from "./format.ts";

export interface LegacyServicesLocation {
  scope: PlaybookScope;
  dir: string;
  services: string[];
}

export interface MigrateResult {
  dry_run: boolean;
  created: string[];
  skipped: string[];
  warnings: string[];
  sources: LegacyServicesLocation[];
}

function listLegacyServiceDirs(servicesDir: string): string[] {
  if (!existsSync(servicesDir)) return [];
  const names: string[] = [];
  for (const entry of readdirSync(servicesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const svcDir = join(servicesDir, entry.name);
    if (
      existsSync(join(svcDir, "service.toml")) ||
      existsSync(join(svcDir, "runbooks")) ||
      existsSync(join(svcDir, "checks"))
    ) {
      names.push(entry.name);
    }
  }
  return names.sort();
}

/** Detects legacy 0.x `services/` directories in project (`.wiz-browser/services`) and user (`~/.wiz-browser/services`). */
export function detectLegacyServices(cwd = process.cwd()): LegacyServicesLocation[] {
  const found: LegacyServicesLocation[] = [];
  const projRoot = workspace.projectRoot(cwd);
  if (projRoot) {
    const projServices = join(projRoot, "services");
    const services = listLegacyServiceDirs(projServices);
    if (services.length) found.push({ scope: "project", dir: projServices, services });
  }
  const userServices = join(workspace.home(), "services");
  const userList = listLegacyServiceDirs(userServices);
  if (userList.length) found.push({ scope: "user", dir: userServices, services: userList });
  return found;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function strArr(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x).trim()).filter(Boolean);
}

function parseParams(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
    else if (v && typeof v === "object" && !Array.isArray(v) && "description" in v) {
      out[k] = String((v as { description: unknown }).description ?? "");
    }
  }
  return out;
}

function convertServiceToml(filePath: string, serviceDirName: string, keepApproved: boolean): SiteSpec {
  const parsed = parseToml(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  const site = validateSiteId(str(parsed.service) || serviceDirName);
  const base_url = str(parsed.base_url);
  const pages: SitePage[] = [];
  if (Array.isArray(parsed.pages)) {
    for (const p of parsed.pages) {
      if (!p || typeof p !== "object" || Array.isArray(p)) continue;
      const rec = p as Record<string, unknown>;
      const url = str(rec.url);
      if (url) pages.push({ url, purpose: str(rec.purpose) });
    }
  }
  const explicitAllowed = strArr(parsed.allowed_domains);
  const domains = inferHostsFromUrls([base_url, ...pages.map((p) => p.url), ...explicitAllowed]);
  let login: SiteLogin | undefined;
  if (parsed.login && typeof parsed.login === "object" && !Array.isArray(parsed.login)) {
    const rec = parsed.login as Record<string, unknown>;
    const loginUrl = str(rec.url);
    login = { required: Boolean(rec.required), ...(loginUrl ? { url: loginUrl } : {}) };
  }
  const viewport = str(parsed.viewport);
  const description = str(parsed.description);
  return {
    site,
    title: site,
    description,
    status: keepApproved ? "approved" : "draft",
    base_url,
    domains,
    allowed_domains: explicitAllowed,
    ...(viewport ? { viewport } : {}),
    ...(login ? { login } : {}),
    pages,
    facts: strArr(parsed.facts),
  };
}

function convertRunbookToml(
  filePath: string,
  serviceName: string,
  stem: string,
  keepApproved: boolean,
  siteDomains: string[],
): PlaybookSpec {
  const parsed = parseToml(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  const id = validatePlaybookId(`${serviceName}/${str(parsed.name) || stem}`);
  const start_url = str(parsed.start_url);
  const goal = str(parsed.goal) || id;
  const rawStatus = str(parsed.status);
  const status: PlaybookStatus = keepApproved && rawStatus === "approved" ? "approved" : "draft";
  const facts: string[] = [];
  const steps: string[] = [];
  if (Array.isArray(parsed.steps)) {
    for (const rawStep of parsed.steps) {
      if (!rawStep || typeof rawStep !== "object" || Array.isArray(rawStep)) continue;
      const s = rawStep as Record<string, unknown>;
      const instr = str(s.instruction);
      if (!instr) continue;
      const prefix = str(s.actor) === "human" ? "[person] " : "";
      const doneWhen = str(s.done_when);
      steps.push(`${prefix}${instr}${doneWhen ? ` (done when: ${doneWhen})` : ""}`);
      for (const h of strArr(s.hints)) {
        if (!facts.includes(h)) facts.push(h);
      }
    }
  }
  const domains = inferHostsFromUrls([start_url]);
  const focus = strArr(parsed.focus);
  const skip = strArr(parsed.skip);
  return {
    id,
    title: goal,
    status,
    domains: domains.length ? domains : siteDomains,
    allowed_domains: [],
    start_url,
    mode: "normal",
    facts,
    params: parseParams(parsed.params),
    steps,
    checks: [],
    ...(focus.length ? { focus } : {}),
    ...(skip.length ? { skip } : {}),
  };
}

interface ParsedCheckFile {
  targetPlaybookId: string | null;
  expects: string[];
  standalone: PlaybookSpec;
}

function convertCheckToml(filePath: string, serviceName: string, stem: string, keepApproved: boolean): ParsedCheckFile {
  const parsed = parseToml(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  const rawRunbook = str(parsed.runbook);
  const env = str(parsed.env);
  const mode: PlaybookMode = env === "read-only" || env === "production" ? "read_only" : "normal";
  const status: PlaybookStatus = keepApproved && str(parsed.status) === "approved" ? "approved" : "draft";
  const start_url = str(parsed.start_url);
  const expects: string[] = [];
  const steps: string[] = [];
  const titles: string[] = [];
  if (Array.isArray(parsed.checks)) {
    for (const item of parsed.checks) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const c = item as Record<string, unknown>;
      const t = str(c.title);
      if (t) titles.push(t);
      for (const s of strArr(c.steps)) steps.push(s);
      for (const e of strArr(c.expect)) expects.push(e);
    }
  }
  const id = validatePlaybookId(`${serviceName}/${stem}`);
  return {
    targetPlaybookId: rawRunbook || null,
    expects,
    standalone: {
      id,
      title: titles[0] || id,
      status,
      domains: inferHostsFromUrls([start_url]),
      allowed_domains: [],
      start_url,
      mode,
      facts: [],
      params: parseParams(parsed.params),
      steps,
      checks: expects,
    },
  };
}

function listTomlStems(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".toml"))
    .map((e) => e.name.replace(/\.toml$/, ""))
    .sort();
}

/** Migrates 0.x `services/` folders into `playbooks/` without overwriting existing files or deleting `services/`. */
export function migrateLegacyServices(
  options: { scope?: PlaybookScope | "all"; dryRun?: boolean; keepApproved?: boolean; cwd?: string } = {},
): MigrateResult {
  const cwd = options.cwd ?? process.cwd();
  const scopeFilter = options.scope ?? "all";
  const dryRun = Boolean(options.dryRun);
  const keepApproved = Boolean(options.keepApproved);
  const sources = detectLegacyServices(cwd).filter((loc) => scopeFilter === "all" || loc.scope === scopeFilter);

  const created: string[] = [];
  const skipped: string[] = [];
  const warnings: string[] = [];

  for (const loc of sources) {
    const playbooksRoot = join(dirname(loc.dir), "playbooks");
    for (const svcName of loc.services) {
      const svcDir = join(loc.dir, svcName);
      const serviceToml = join(svcDir, "service.toml");
      let siteDomains: string[] = [];
      let siteId = svcName;
      try {
        siteId = validateSiteId(svcName);
      } catch (err) {
        warnings.push(err instanceof Error ? err.message : String(err));
        continue;
      }

      if (existsSync(serviceToml)) {
        try {
          const siteSpec = convertServiceToml(serviceToml, svcName, keepApproved);
          siteId = siteSpec.site;
          siteDomains = siteSpec.domains;
          assertScopeAllowsLocations(
            loc.scope,
            [siteSpec.base_url, ...siteSpec.pages.map((page) => page.url)],
            siteSpec.domains,
          );
          const outPath = join(playbooksRoot, siteId, "_site.toml");
          if (existsSync(outPath)) {
            skipped.push(outPath);
          } else {
            if (!dryRun) {
              mkdirSync(dirname(outPath), { recursive: true });
              writeFileAtomic(outPath, serializeSite(siteSpec));
            }
            created.push(outPath);
          }
        } catch (err) {
          warnings.push(`${serviceToml}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const playbooksById = new Map<string, PlaybookSpec>();
      for (const stem of listTomlStems(join(svcDir, "runbooks"))) {
        const rbFile = join(svcDir, "runbooks", `${stem}.toml`);
        try {
          const spec = convertRunbookToml(rbFile, siteId, stem, keepApproved, siteDomains);
          playbooksById.set(spec.id, spec);
        } catch (err) {
          warnings.push(`${rbFile}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      for (const stem of listTomlStems(join(svcDir, "checks"))) {
        const chkFile = join(svcDir, "checks", `${stem}.toml`);
        try {
          const parsed = convertCheckToml(chkFile, siteId, stem, keepApproved);
          if (parsed.targetPlaybookId && playbooksById.has(parsed.targetPlaybookId)) {
            const target = playbooksById.get(parsed.targetPlaybookId) as PlaybookSpec;
            target.checks = [...new Set([...target.checks, ...parsed.expects])];
            if (parsed.standalone.mode === "read_only") target.mode = "read_only";
          } else {
            let candidate = parsed.standalone;
            if (playbooksById.has(candidate.id)) {
              candidate = { ...candidate, id: validatePlaybookId(`${siteId}/check-${stem}`) };
            }
            playbooksById.set(candidate.id, candidate);
          }
        } catch (err) {
          warnings.push(`${chkFile}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      for (const spec of playbooksById.values()) {
        const outPath = join(playbooksRoot, `${spec.id}.toml`);
        if (existsSync(outPath)) {
          skipped.push(outPath);
        } else {
          try {
            assertScopeAllowsLocations(loc.scope, [spec.start_url], spec.domains);
          } catch (err) {
            warnings.push(`${spec.id}: ${err instanceof Error ? err.message : String(err)}`);
            continue;
          }
          if (!dryRun) {
            mkdirSync(dirname(outPath), { recursive: true });
            writeFileAtomic(outPath, serializePlaybook(spec));
          }
          created.push(outPath);
        }
      }
    }
  }

  return { dry_run: dryRun, created, skipped, warnings, sources };
}
