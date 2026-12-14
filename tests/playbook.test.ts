/** Unit tests for unified Playbooks (CRUD, auto-matching, secret redaction, approval, regression state, CSV/JSON rows). */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  approvePlaybook,
  distillFromHistory,
  fillParams,
  listPlaybooks,
  loadBatchInputRows,
  loadCheckRecord,
  loadPlaybook,
  matchPlaybooks,
  saveCheckRecord,
  savePlaybook,
  validatePlaybookId,
} from "../src/storage/playbook.ts";
import { tmpPath } from "./helpers.ts";

test("savePlaybook, project-over-user precedence, and approvePlaybook work cleanly", () => {
  const cwd = tmpPath();
  mkdirSync(cwd, { recursive: true });

  const userPb = savePlaybook(
    {
      id: "shop/search",
      title: "User search",
      status: "draft",
      domains: ["shop.test"],
      start_url: "https://shop.test/search",
      mode: "normal",
      facts: ["User fact"],
      params: { q: "Query" },
      steps: ["Search {q}"],
      checks: ["text:Results"],
    },
    "user",
    cwd,
  );
  expect(userPb.status).toBe("draft");
  expect(userPb.scope).toBe("user");

  // Project playbook with same id overrides user playbook
  const projPb = savePlaybook(
    {
      id: "shop/search",
      title: "Project search",
      status: "draft",
      domains: ["shop.test"],
      start_url: "https://shop.test/search",
      mode: "read_only",
      facts: ["Project fact"],
      params: { q: "Query" },
      steps: ["Search {q}"],
      checks: ["text:Results"],
    },
    "project",
    cwd,
  );
  expect(projPb.scope).toBe("project");
  expect(listPlaybooks(cwd)).toHaveLength(1);
  expect(loadPlaybook("shop/search", cwd)?.title).toBe("Project search");

  // Draft playbooks are never auto-matched until approved
  expect(matchPlaybooks("https://shop.test/search", "Search query", cwd).matched).toBeNull();

  const approved = approvePlaybook("shop/search", cwd);
  expect(approved.status).toBe("approved");
  const matched = matchPlaybooks("https://shop.test/search", "Project search query", cwd);
  expect(matched.matched?.id).toBe("shop/search");
  expect(matched.domainFacts).toEqual(["Project fact"]);
});

test("distillFromHistory strips URL query secrets and converts typed fields into params", () => {
  const draft = distillFromHistory({
    id: "crm/create",
    title: "Create customer",
    startUrl: "https://crm.test/new?token=secret123&user=alice",
    history: [
      { kind: "fill", action: "Customer Name", text: "Alice Secret" },
      { kind: "click", action: "Submit" },
      { kind: "tab", action: "TAB_2" },
    ],
  });
  expect(draft.status).toBe("draft");
  expect(draft.start_url).toBe("https://crm.test/new");
  expect(draft.domains).toEqual(["crm.test"]);
  expect(draft.params).toHaveProperty("customer_name");
  expect(draft.steps.join("\n")).not.toContain("Alice Secret");
  expect(draft.steps.join("\n")).not.toContain("secret123");
  expect(draft.steps[0]).toContain("{customer_name}");
});

test("fillParams, validatePlaybookId, check records, and CSV/JSON batch loading", () => {
  expect(fillParams("Book {nights} nights", { nights: "2" })).toBe("Book 2 nights");
  expect(() => fillParams("Book {missing}", {})).toThrow("Missing required playbook parameter");
  expect(() => validatePlaybookId("../escape")).toThrow("Invalid playbook id");

  saveCheckRecord({
    id: "shop/search",
    digest: "abc123",
    timestamp: "2026-12-14T00:00:00Z",
    results: { "text:OK": "PASS" },
  });
  expect(loadCheckRecord("shop/search")?.results["text:OK"]).toBe("PASS");

  const dir = tmpPath();
  mkdirSync(dir, { recursive: true });
  const csvFile = join(dir, "rows.csv");
  writeFileSync(csvFile, 'city,note\nKyoto,"2 nights, breakfast"\nTokyo,1 night\n');
  expect(loadBatchInputRows(csvFile)).toEqual([
    { city: "Kyoto", note: "2 nights, breakfast" },
    { city: "Tokyo", note: "1 night" },
  ]);

  const jsonFile = join(dir, "rows.json");
  writeFileSync(jsonFile, JSON.stringify([{ city: "Osaka", nights: 3 }]));
  expect(loadBatchInputRows(jsonFile)).toEqual([{ city: "Osaka", nights: "3" }]);
});
