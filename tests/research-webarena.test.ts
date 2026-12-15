import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { answerOf } from "../research/webarena/answer.ts";
import {
  COMMANDS,
  maybeResetShoppingAdminBookmarks,
  resetShoppingAdminBookmarks,
  resetSiteContainer,
  stripTaskSuppliedStartOptions,
} from "../research/webarena/commands.ts";
import { loadConfig } from "../research/webarena/config.ts";
import { materializeHar, newestHarFile, uniqueHarPath } from "../research/webarena/har.ts";
import { writeHtmlReport } from "../research/webarena/html.ts";
import { summarizeRunDir } from "../research/webarena/report.ts";
import { WebArenaError } from "../research/webarena/sites.ts";
import { UsageError } from "../src/args.ts";
import { tmpPath } from "./helpers.ts";

describe("stripTaskSuppliedStartOptions", () => {
  test("preserves clean start arguments without ignored flags", () => {
    const clean = ["--step", "Open home", "--value", "x", "--run"];
    expect(stripTaskSuppliedStartOptions(clean)).toEqual({
      args: clean,
      ignored: [],
    });
  });

  test("strips space-separated and =-separated --goal, --url, and --har while keeping remaining flags", () => {
    const input = [
      "--goal",
      "Custom goal",
      "--step",
      "Filter orders",
      "--url=https://example.invalid/",
      "--value",
      "pending",
      "--har",
      "custom.har",
      "--id",
      "sess-1",
      "--run",
    ];
    expect(stripTaskSuppliedStartOptions(input)).toEqual({
      args: ["--step", "Filter orders", "--value", "pending", "--id", "sess-1", "--run"],
      ignored: ["--goal", "--url", "--har"],
    });
  });

  test("strips a single empty task-supplied flag", () => {
    expect(stripTaskSuppliedStartOptions(["--goal=", "--run"])).toEqual({
      args: ["--run"],
      ignored: ["--goal"],
    });
  });
});

describe("resetShoppingAdminBookmarks", () => {
  test("deletes current ui_bookmark rows and parses ROW_COUNT", () => {
    let called: { file: string; args: string[] } | null = null;
    const result = resetShoppingAdminBookmarks({
      container: "custom_admin",
      exec: (file, args) => {
        called = { file, args };
        return "2\n";
      },
    });
    expect(called).toEqual({
      file: "docker",
      args: [
        "exec",
        "custom_admin",
        "mysql",
        "-N",
        "-B",
        "-u",
        "magentouser",
        "-pMyPassword",
        "magentodb",
        "-e",
        "DELETE FROM ui_bookmark WHERE identifier = 'current'; SELECT ROW_COUNT();",
      ],
    });
    expect(result).toEqual({ container: "custom_admin", deleted: 2 });
  });

  test("returns null and notifies onWarning when allowMissing is true and docker fails", () => {
    const warnings: string[] = [];
    const result = resetShoppingAdminBookmarks({
      container: "missing_admin",
      allowMissing: true,
      exec: () => {
        throw new Error("No such container");
      },
      onWarning: (msg) => {
        warnings.push(msg);
      },
    });
    expect(result).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("missing_admin");
    expect(warnings[0]).toContain("No such container");
  });

  test("throws WebArenaError when allowMissing is false and docker fails", () => {
    expect(() =>
      resetShoppingAdminBookmarks({
        container: "missing_admin",
        allowMissing: false,
        exec: () => {
          throw new Error("No such container");
        },
      }),
    ).toThrow(WebArenaError);
  });
});

function captureIO() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      out: (text: string) => {
        out.push(text);
      },
      err: (text: string) => {
        err.push(text);
      },
    },
    out,
    err,
  };
}

describe("maybeResetShoppingAdminBookmarks", () => {
  test("resets bookmarks and writes RESET_BOOKMARKS when deleted > 0", () => {
    const { io, out, err } = captureIO();
    let calls = 0;
    const result = maybeResetShoppingAdminBookmarks(["shopping_admin"], io, (opts) => {
      calls++;
      expect(opts?.allowMissing).toBe(true);
      return { container: "webarena_verified_shopping_admin", deleted: 3 };
    });
    expect(calls).toBe(1);
    expect(result).toEqual({ container: "webarena_verified_shopping_admin", deleted: 3 });
    expect(out).toEqual(["RESET_BOOKMARKS container=webarena_verified_shopping_admin deleted=3\n"]);
    expect(err).toEqual([]);
  });

  test("skips RESET_BOOKMARKS output when deleted is 0", () => {
    const { io, out, err } = captureIO();
    const result = maybeResetShoppingAdminBookmarks(["__SHOPPING_ADMIN__"], io, () => ({
      container: "webarena_verified_shopping_admin",
      deleted: 0,
    }));
    expect(result).toEqual({ container: "webarena_verified_shopping_admin", deleted: 0 });
    expect(out).toEqual([]);
    expect(err).toEqual([]);
  });

  test("emits WARNING without throwing when reset fails", () => {
    const { io, out, err } = captureIO();
    const result = maybeResetShoppingAdminBookmarks(["shopping_admin"], io, (opts) =>
      resetShoppingAdminBookmarks({
        ...opts,
        container: "missing_admin",
        exec: () => {
          throw new Error("Container not running");
        },
      }),
    );
    expect(result).toBeNull();
    expect(out).toEqual([]);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(/^WARNING: .*missing_admin.*Container not running\n$/);
  });

  test("does not call resetFn for non-shopping_admin sites", () => {
    const { io, out, err } = captureIO();
    let calls = 0;
    const result = maybeResetShoppingAdminBookmarks(["shopping", "reddit"], io, () => {
      calls++;
      return { container: "unexpected", deleted: 1 };
    });
    expect(calls).toBe(0);
    expect(result).toBeNull();
    expect(out).toEqual([]);
    expect(err).toEqual([]);
  });
});

describe("resetSiteContainer", () => {
  test("inherits --port and --env-ctrl-port from docker inspect and runs stop then start", () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const result = resetSiteContainer("__SHOPPING_ADMIN__", {
      exec: (file, args) => {
        calls.push({ file, args });
        if (file === "docker" && args[0] === "inspect") {
          return JSON.stringify({
            "80/tcp": [{ HostIp: "0.0.0.0", HostPort: "7780" }],
            "8877/tcp": [{ HostIp: "0.0.0.0", HostPort: "7781" }],
          });
        }
        return "";
      },
    });
    expect(result).toEqual({
      site: "shopping_admin",
      container: "webarena_verified_shopping_admin",
      port: 7780,
      envCtrlPort: 7781,
    });
    expect(calls).toEqual([
      {
        file: "docker",
        args: ["inspect", "--format", "{{json .HostConfig.PortBindings}}", "webarena_verified_shopping_admin"],
      },
      {
        file: "uvx",
        args: ["webarena-verified", "env", "stop", "--site", "shopping_admin"],
      },
      {
        file: "uvx",
        args: [
          "webarena-verified",
          "env",
          "start",
          "--site",
          "shopping_admin",
          "--port",
          "7780",
          "--env-ctrl-port",
          "7781",
        ],
      },
    ]);
  });

  test("continues without port options when docker inspect fails", () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const result = resetSiteContainer("reddit", {
      exec: (file, args) => {
        calls.push({ file, args });
        if (file === "docker") throw new Error("No such object");
        return "";
      },
    });
    expect(result).toEqual({
      site: "reddit",
      container: "webarena_verified_reddit",
    });
    expect(calls).toEqual([
      {
        file: "docker",
        args: ["inspect", "--format", "{{json .HostConfig.PortBindings}}", "webarena_verified_reddit"],
      },
      {
        file: "uvx",
        args: ["webarena-verified", "env", "stop", "--site", "reddit"],
      },
      {
        file: "uvx",
        args: ["webarena-verified", "env", "start", "--site", "reddit"],
      },
    ]);
  });

  test("prefers 80/tcp over earlier non-8877/tcp port bindings such as 22/tcp", () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const result = resetSiteContainer("shopping_admin", {
      exec: (file, args) => {
        calls.push({ file, args });
        if (file === "docker" && args[0] === "inspect") {
          return JSON.stringify({
            "22/tcp": [{ HostIp: "0.0.0.0", HostPort: "2222" }],
            "80/tcp": [{ HostIp: "0.0.0.0", HostPort: "7780" }],
            "8877/tcp": [{ HostIp: "0.0.0.0", HostPort: "7781" }],
          });
        }
        return "";
      },
    });
    expect(result).toEqual({
      site: "shopping_admin",
      container: "webarena_verified_shopping_admin",
      port: 7780,
      envCtrlPort: 7781,
    });
    expect(calls[2]).toEqual({
      file: "uvx",
      args: [
        "webarena-verified",
        "env",
        "start",
        "--site",
        "shopping_admin",
        "--port",
        "7780",
        "--env-ctrl-port",
        "7781",
      ],
    });
  });

  test("falls back to config active URL port when docker inspect fails", () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const result = resetSiteContainer("shopping_admin", {
      config: {
        environments: {
          shopping_admin: {
            urls: ["http://localhost:7780/admin", "http://localhost:7790/admin"],
            active_url_idx: 1,
          },
        },
        agent_response_file_name: "agent_response.json",
        trace_file_name: "network.har",
        eval_result_file_name: "eval_result.json",
      },
      exec: (file, args) => {
        calls.push({ file, args });
        if (file === "docker") throw new Error("No such object");
        return "";
      },
    });
    expect(result).toEqual({
      site: "shopping_admin",
      container: "webarena_verified_shopping_admin",
      port: 7790,
    });
    expect(calls[2]).toEqual({
      file: "uvx",
      args: ["webarena-verified", "env", "start", "--site", "shopping_admin", "--port", "7790"],
    });
  });

  test("throws WebArenaError on unknown site without invoking exec", () => {
    let called = false;
    expect(() =>
      resetSiteContainer("unknown_site", {
        exec: () => {
          called = true;
          return "";
        },
      }),
    ).toThrow(WebArenaError);
    expect(called).toBe(false);
  });

  test("throws WebArenaError when uvx env stop fails and does not invoke env start", () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    expect(() =>
      resetSiteContainer("shopping", {
        exec: (file, args) => {
          calls.push({ file, args });
          if (file === "uvx" && args[2] === "stop") throw new Error("stop failed");
          return "";
        },
      }),
    ).toThrow(WebArenaError);
    expect(calls.map((c) => `${c.file}:${c.args.slice(0, 3).join(" ")}`)).toEqual([
      "docker:inspect --format {{json .HostConfig.PortBindings}}",
      "uvx:webarena-verified env stop",
    ]);
  });

  test("throws WebArenaError when uvx env start fails", () => {
    expect(() =>
      resetSiteContainer("shopping", {
        exec: (file, args) => {
          if (file === "uvx" && args[2] === "start") throw new Error("start failed");
          return "{}";
        },
      }),
    ).toThrow(WebArenaError);
  });
});

describe("reset-site command validation", () => {
  test("throws UsageError when --site is missing or extra positional args are given", async () => {
    const { io } = captureIO();
    await expect(COMMANDS["reset-site"]([], io)).rejects.toThrow(UsageError);
    await expect(COMMANDS["reset-site"](["--site", "shopping", "extra"], io)).rejects.toThrow(UsageError);
  });
});

describe("writeHtmlReport", () => {
  test("shows who chose each step as the log says, claude in logs of earlier versions", () => {
    const dir = tmpPath();
    mkdirSync(join(dir, "1"));
    const step = { type: "step", attempt: 1, operation: "CLICK", action: "Search" };
    const lines = [
      { ...step, step: 1, decided_by: "claude" },
      { ...step, step: 2, decided_by: "host" },
    ];
    writeFileSync(join(dir, "1", "webhand.jsonl"), lines.map((x) => `${JSON.stringify(x)}\n`).join(""));
    writeHtmlReport(dir, {
      environments: {},
      agent_response_file_name: "agent_response.json",
      trace_file_name: "network.har",
      eval_result_file_name: "eval_result.json",
    });
    const html = readFileSync(join(dir, "1", "1.html"), "utf8");
    expect(html).toContain("Chosen by: claude /");
    expect(html).toContain("Chosen by: host /");
  });
});

describe("answerOf", () => {
  test.each([
    ['{"task_type":"MUTATE","status":"SUCCESS","retrieved_data":[]}', { task_type: "MUTATE", status: "SUCCESS" }],
    [
      'Result:\n```json\n{\n  "task_type": "RETRIEVE",\n  "status": "NOT_FOUND_ERROR",\n  "retrieved_data": null\n}\n```',
      { task_type: "RETRIEVE", status: "NOT_FOUND_ERROR" },
    ],
    ['`{"task_type":"navigate","status":"success"}`', { task_type: "NAVIGATE", status: "SUCCESS" }],
  ])("reads %j", (said, answer) => {
    expect(answerOf(said)).toEqual(answer);
  });

  test.each(["done", "{}", '{"task_type":"GUESS","status":"SUCCESS"}', '{"task_type":"RETRIEVE","status":"SUCCESS"}'])(
    "is null for %j",
    (said) => {
      expect(answerOf(said)).toBeNull();
    },
  );
});

describe("per-run HAR files", () => {
  test("uniqueHarPath stays in the task folder with a run-unique network name", () => {
    const dir = tmpPath();
    const first = uniqueHarPath(dir, "network.har");
    const second = uniqueHarPath(dir, "network.har");
    expect(first.startsWith(dir)).toBe(true);
    expect(first).not.toBe(second);
    expect(first).toMatch(/\/network-[^/]+\.har$/);
  });

  test("materializeHar copies the newest per-run file by start timestamp onto the canonical trace name with mode 0600", () => {
    const dir = tmpPath();
    const olderStart = join(dir, "network-20260101-000000-aaaaaa.har");
    const newerStart = join(dir, "network-20260101-000001-bbbbbb.har");
    writeFileSync(olderStart, "old");
    writeFileSync(newerStart, "new");
    // Simulate an older run flushed later (e.g. by session-reaper 30 min later): newer start timestamp still wins.
    utimesSync(newerStart, new Date("2026-01-01T00:00:02Z"), new Date("2026-01-01T00:00:02Z"));
    utimesSync(olderStart, new Date("2026-01-01T00:30:00Z"), new Date("2026-01-01T00:30:00Z"));
    expect(newestHarFile(dir, "network.har")).toBe(newerStart);
    expect(materializeHar(dir, "network.har")).toBe(join(dir, "network.har"));
    expect(readFileSync(join(dir, "network.har"), "utf8")).toBe("new");
    expect(statSync(join(dir, "network.har")).mode & 0o777).toBe(0o600);
    // Even if canonical network.har exists with a newer mtime, the per-run file wins.
    utimesSync(join(dir, "network.har"), new Date("2026-01-01T01:00:00Z"), new Date("2026-01-01T01:00:00Z"));
    expect(newestHarFile(dir, "network.har")).toBe(newerStart);
    // A pinned per-run file wins over the newest choice.
    expect(materializeHar(dir, "network.har", "network-20260101-000000-aaaaaa.har")).toBe(join(dir, "network.har"));
    expect(readFileSync(join(dir, "network.har"), "utf8")).toBe("old");
    expect(materializeHar(tmpPath(), "network.har")).toBe(null);

    // Legacy folder with only canonical network.har still falls back to it.
    const legacyDir = tmpPath();
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, "network.har"), "legacy");
    expect(newestHarFile(legacyDir, "network.har")).toBe(join(legacyDir, "network.har"));
  });

  test("summarizeRunDir and writeHtmlReport resolve per-run HAR paths and render page_closed events", () => {
    const outDir = tmpPath();
    const taskDir = join(outDir, "12");
    mkdirSync(taskDir, { recursive: true });
    const perRunHar = join(taskDir, "network-20261215T110000-123-abcdef.har");
    writeFileSync(perRunHar, "{}");
    writeFileSync(
      join(taskDir, "webhand.jsonl"),
      [
        JSON.stringify({ type: "run_start", goal: "Close test" }),
        JSON.stringify({ type: "page_closed", url: "https://shop.test/done", remaining_tabs: 0 }),
        JSON.stringify({ type: "run_end", status: "closed_by_page", reason: "Page closed itself", attempts: 1 }),
      ].join("\n"),
    );
    const { config } = loadConfig(null);
    const summary = summarizeRunDir(outDir, config);
    expect(summary.tasks[0]?.har_path).toBe(perRunHar);
    expect(summary.tasks[0]?.status).toBe("closed_by_page");

    writeHtmlReport(outDir, config);
    const taskHtml = readFileSync(join(taskDir, "12.html"), "utf8");
    expect(taskHtml).toContain("network-20261215T110000-123-abcdef.har");
    expect(taskHtml).toContain("Page closed itself: https://shop.test/done (remaining tabs: 0)");
  });
});
