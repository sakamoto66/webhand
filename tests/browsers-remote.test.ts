// biome-ignore-all lint/suspicious/noTemplateCurlyInString: ${VAR} is browsers.json syntax.
/** A remote browser made by an API (the Browser Run shape): fetch is mocked, so nothing leaves the machine. */

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { home } from "../src/core/workspace.ts";
import { engineFor } from "../src/engines/index.ts";
import * as session from "../src/storage/session.ts";

const API = "https://api.cloudflare.com/client/v4/accounts/acct/browser-run/devtools/browser";

const BASE = "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/browser-run/devtools/browser";
const DEFINITION = {
  type: "remote",
  headers: { Authorization: "Bearer ${CLOUDFLARE_API_TOKEN}" },
  session: {
    create: { url: `${BASE}?keep_alive=1200000` },
    url_from: "webSocketDebuggerUrl",
    id_from: "sessionId",
    delete: { url: `${BASE}/{session_id}` },
  },
};

beforeEach(() => {
  mkdirSync(home(), { recursive: true });
  writeFileSync(join(home(), "browsers.json"), JSON.stringify({ browsers: { cloud: DEFINITION } }));
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acct");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "secret-token");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

test("start creates a session as declared and saves no key", async () => {
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(reply({ sessionId: "s1", webSocketDebuggerUrl: `wss://x/${"s1"}` }));
  const state = await session.startChrome({ engine: "cloud" });
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toBe(`${API}?keep_alive=1200000`);
  expect(init?.method).toBe("POST");
  expect(init?.headers).toEqual({ Authorization: "Bearer secret-token" });
  expect(state).toMatchObject({
    engine: "cloud",
    session_id: "s1",
    cdp: "wss://x/s1",
    saved_profile: null,
  });
  expect(state.pid).toBeUndefined();
  expect(JSON.stringify(state)).not.toContain("secret-token");
});

test("it has no saved profile and no window", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch");
  await expect(session.startChrome({ engine: "cloud", profile: "work" })).rejects.toThrow(/no saved profile/);
  await expect(session.startChrome({ engine: "cloud", headed: true })).rejects.toThrow(/no window/);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("without the account and key it is an error before any request", async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  const fetchMock = vi.spyOn(globalThis, "fetch");
  await expect(session.startChrome({ engine: "cloud" })).rejects.toThrow(/CLOUDFLARE_API_TOKEN/);
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each([
  ["an error answer", () => reply({}, 403), /answered 403/],
  ["an answer with no session", () => reply({ result: 1 }), /gave no session/],
])("a start that fails: %s", async (_name, answer, message) => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(answer());
  await expect(session.startChrome({ engine: "cloud" })).rejects.toThrow(message);
});

test("an unreachable API is a SessionError", async () => {
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
  await expect(session.startChrome({ engine: "cloud" })).rejects.toThrow(session.SessionError);
});

test("stop deletes the session from the saved definition and never throws", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply({ status: "closing" }));
  const state = { engine: "cloud", browser: DEFINITION, session_id: "s1" };
  writeFileSync(join(home(), "browsers.json"), "{}"); // The file may change while the session runs.
  await session.stopChrome(state);
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toBe(`${API}/s1`);
  expect(init?.method).toBe("DELETE");
  fetchMock.mockRejectedValue(new Error("offline"));
  await expect(session.stopChrome(state)).resolves.toBeUndefined();
});

test("a connection carries the key in the handshake, built from the environment", async () => {
  const seen: string[] = [];
  const server = createServer();
  server.on("upgrade", (request, socket) => {
    seen.push(String(request.headers.authorization));
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await expect(engineFor("cloud").attach({ cdp: `ws://127.0.0.1:${port}/x` }, null)).rejects.toThrow();
  } finally {
    server.close();
  }
  expect(seen).toEqual(["Bearer secret-token"]);
});
