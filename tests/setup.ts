/** Tests never read or write the person's ~/.webhand and never call Jev or start acpx. */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { defaults } from "../research/batch/deps.ts";
import { deps } from "../src/commands/context.ts";

const blockJev = () => {
  throw new Error("Tests never call Jev. Replace deps.policy");
};

const blockAcpx = () => {
  throw new Error("Tests never start acpx. Give batch() a fake deps.acpx");
};

deps.policy = blockJev;
// The batch's real deps: a test that forgets to pass its own would start a host on the person's subscription.
defaults.acpx = blockAcpx;
defaults.acpxVersion = blockAcpx;
defaults.warm = blockAcpx;

const original = { ...deps };

beforeEach(() => {
  vi.stubEnv("WEBHAND_HOME", join(mkdtempSync(join(tmpdir(), "webhand-test-")), "workspace"));
  vi.stubEnv("WEBHAND_ENGINE", "chrome"); // Output must not depend on which browsers this machine has.
  vi.stubEnv("WEBHAND_SCREENSHOTS", ""); // A test turns capture on itself; the person's shell may have it on.
  vi.stubEnv("WEBHAND_HAR", ""); // Same for HAR capture: opt-in per test.
  vi.stubEnv("WEBHAND_RESEARCH_BATCHES", join(mkdtempSync(join(tmpdir(), "webhand-test-")), "batches.db"));
  deps.policy = blockJev;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Object.assign(deps, original);
});
