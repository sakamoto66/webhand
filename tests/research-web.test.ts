/** The research fixture server and its cross-process automatic lifecycle, without Chrome or Jev. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { acquireResearchWeb, downResearchWeb, startResearchServer, upResearchWeb } from "../research/web.ts";
import { researchStartUrl, run, taskGoalLine } from "../research/wiz-browser.ts";
import { inDirectory, processAlive, processGone, tmpPath } from "./helpers.ts";

const roots: string[] = [];

function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "wiz-browser-research-web-"));
  roots.push(root);
  mkdirSync(join(root, "tasks", "fixtures"), { recursive: true });
  mkdirSync(join(root, "research", "sites"), { recursive: true });
  writeFileSync(join(root, "tasks", "fixtures", "hotel.html"), "<h1>Hotel fixture</h1>");
  writeFileSync(join(root, "research", "sites", "seats.html"), "<h1>Seats fixture</h1>");
  writeFileSync(join(root, ".env"), "SECRET=do-not-serve\n");
  return root;
}

async function reachable(base: string): Promise<boolean> {
  try {
    return (await fetch(base, { signal: AbortSignal.timeout(500) })).ok;
  } catch {
    return false;
  }
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await downResearchWeb(root);
    rmSync(root, { recursive: true, force: true });
  }
});

describe("research web server", () => {
  test("serves a root index, fixture pages and query strings on an OS-assigned port", async () => {
    const root = fixtureRoot();
    const { server, base } = await startResearchServer(root);
    try {
      expect(new URL(base).port).not.toBe("0");
      const index = await (await fetch(`${base}/`)).text();
      expect(index).toContain('href="/tasks/fixtures/hotel.html"');
      expect(index).toContain('href="/research/sites/seats.html"');
      const page = await fetch(`${base}/tasks/fixtures/hotel.html?scenario=travel`);
      expect(page.ok).toBe(true);
      expect(await page.text()).toContain("Hotel fixture");
      expect((await fetch(`${base}/.env`)).status).toBe(404);
      expect((await fetch(`${base}/tasks/fixtures/missing.html`)).status).toBe(404);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  test("manual up is idempotent and down stops the server", async () => {
    const root = fixtureRoot();
    const first = await upResearchWeb(root);
    const second = await upResearchWeb(root);
    expect(second.pid).toBe(first.pid);
    expect(second.base).toBe(first.base);
    expect(await reachable(first.base)).toBe(true);
    expect((await downResearchWeb(root))?.pid).toBe(first.pid);
    expect(await reachable(first.base)).toBe(false);
    expect(await downResearchWeb(root)).toBeNull();
  });

  test("the last automatic lease stops the server, but a manual server stays up", async () => {
    const root = fixtureRoot();
    const first = await acquireResearchWeb(root);
    const second = await acquireResearchWeb(root);
    expect(second.pid).toBe(first.pid);
    await first.release();
    await first.release();
    expect(await reachable(second.base)).toBe(true);
    await second.release();
    expect(await reachable(second.base)).toBe(false);

    const manual = await upResearchWeb(root);
    const lease = await acquireResearchWeb(root);
    await lease.release();
    expect(await reachable(manual.base)).toBe(true);
    await downResearchWeb(root);
  });

  const IDLE_MS = 1_000;
  test("an idle automatic server stops by itself, even with a lease nobody released", async () => {
    vi.stubEnv("WIZ_BROWSER_RESEARCH_WEB_IDLE_MS", String(IDLE_MS));
    const root = fixtureRoot();
    const lease = await acquireResearchWeb(root);
    // Requests keep it up past the limit.
    for (let i = 0; i < 6; i++) {
      await delay(IDLE_MS / 4);
      expect(await reachable(lease.base)).toBe(true);
    }
    await processGone(lease.pid);
    expect(existsSync(join(root, "runs", "research-web", "server.json"))).toBe(false);
    expect(existsSync(join(root, "runs", "research-web", "lock"))).toBe(false);
    await lease.release();
  });

  test("a step of the wall clock is not idle time", async () => {
    const idleMs = 4_000;
    vi.stubEnv("WIZ_BROWSER_RESEARCH_WEB_IDLE_MS", String(idleMs));
    // In the server process only, the wall clock jumps a minute ahead every 100 ms.
    const jumps = "let n=0;const now=Date.now;Date.now=()=>now()+n*60000;setInterval(()=>n++,100).unref()";
    vi.stubEnv("NODE_OPTIONS", `--import=data:text/javascript,${encodeURIComponent(jumps)}`);
    const lease = await acquireResearchWeb(fixtureRoot());
    // Long enough for an idle check (every quarter of the limit), well short of the limit itself.
    await delay(idleMs * 0.4);
    expect(processAlive(lease.pid)).toBe(true);
  });

  test("an idle manual server stays up, also when `up` came after the automatic start", async () => {
    vi.stubEnv("WIZ_BROWSER_RESEARCH_WEB_IDLE_MS", String(IDLE_MS));
    const manual = await upResearchWeb(fixtureRoot());
    const root = fixtureRoot();
    const lease = await acquireResearchWeb(root);
    expect((await upResearchWeb(root)).pid).toBe(lease.pid);
    await delay(IDLE_MS * 3);
    expect(processAlive(manual.pid)).toBe(true);
    expect(processAlive(lease.pid)).toBe(true);
  });

  test("a server the state no longer names stops when idle, even a manual one", async () => {
    vi.stubEnv("WIZ_BROWSER_RESEARCH_WEB_IDLE_MS", String(IDLE_MS));
    const root = fixtureRoot();
    const orphan = await upResearchWeb(root);
    rmSync(join(root, "runs", "research-web", "server.json"));
    try {
      await processGone(orphan.pid);
    } finally {
      // `down` cannot reach it, so a failure here would leave it running.
      if (processAlive(orphan.pid)) process.kill(orphan.pid);
    }
  });

  test("maps repository file URLs to HTTP without changing external URLs", () => {
    const root = fixtureRoot();
    const file = pathToFileURL(join(root, "tasks", "fixtures", "hotel.html")).href;
    expect(researchStartUrl(`${file}?scenario=travel`, root, "http://127.0.0.1:4321/")).toBe(
      "http://127.0.0.1:4321/tasks/fixtures/hotel.html?scenario=travel",
    );
    expect(researchStartUrl("https://example.test/", root, "http://127.0.0.1:4321")).toBe("https://example.test/");
    expect(researchStartUrl(file, root, "")).toBe(file);
  });

  test("start --task --run shows the task's GOAL, which start prints only without --run", () => {
    expect(taskGoalLine(["--session", "new", "--run"], "Open the fixture")).toBe("GOAL: Open the fixture\n");
    expect(taskGoalLine(["--session", "new"], "Open the fixture")).toBeNull();
  });

  test("a task start that fails before opening Chrome releases its automatic server", async () => {
    const root = fixtureRoot();
    mkdirSync(join(root, "tasks"), { recursive: true });
    writeFileSync(
      join(root, "tasks", "demo.ts"),
      `export const GOAL = "Open the fixture";
export function startUrl(root) { return "file://" + root + "/tasks/fixtures/hotel.html"; }
export async function verify() { return { success: true, evidence: "unused" }; }
`,
    );
    vi.stubEnv("WIZ_BROWSER_RESEARCH_WEB", "1");
    vi.stubEnv("TYPESAFE_API_KEY", "");
    vi.stubEnv("WIZ_BROWSER_HOME", tmpPath());
    await inDirectory(root, async () => {
      await expect(run(["start", "--task", "demo"])).rejects.toThrow("TYPESAFE_API_KEY");
    });
    expect(existsSync(join(root, "runs", "research-web", "server.json"))).toBe(false);
  });

  test("a refused start does not attach its lease to an already-active task session", async () => {
    const root = fixtureRoot();
    mkdirSync(join(root, "tasks"), { recursive: true });
    writeFileSync(
      join(root, "tasks", "demo.ts"),
      `export const GOAL = "Open the fixture";
export function startUrl(root) { return "file://" + root + "/tasks/fixtures/hotel.html"; }
export async function verify() { return { success: true, evidence: "unused" }; }
`,
    );
    const home = tmpPath();
    mkdirSync(join(home, "state"), { recursive: true });
    writeFileSync(join(home, "state", "session.json"), JSON.stringify({ task: "demo" }));
    vi.stubEnv("WIZ_BROWSER_RESEARCH_WEB", "1");
    vi.stubEnv("TYPESAFE_API_KEY", "test");
    vi.stubEnv("WIZ_BROWSER_HOME", home);
    await inDirectory(root, async () => {
      await expect(run(["start", "--task", "demo"])).rejects.toThrow("A session is active");
    });
    expect(existsSync(join(root, "runs", "research-web", "server.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(home, "state", "session.json"), "utf8")).meta).toBeUndefined();
  });
});
