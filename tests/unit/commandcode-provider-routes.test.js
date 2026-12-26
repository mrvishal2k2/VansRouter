// Route-level mocked checks for CommandCode validation and saved-connection tests.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  testProxyUrl: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    json(body, init = {}) {
      return new Response(JSON.stringify(body), {
        status: init.status || 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  },
}));

vi.mock("@/models", () => ({
  getProviderNodeById: vi.fn(),
  getProviderConnectionById: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  updateProviderConnection: mocks.updateProviderConnection,
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));

vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: mocks.testProxyUrl,
}));

const originalFetch = global.fetch;
const { POST: validateProvider } = await import("../../src/app/api/providers/validate/route.js");
const { testSingleConnection } = await import("../../src/app/api/providers/[id]/test/testUtils.js");
const { slugifyPath } = await import("../../open-sse/shared/commandCodeHeaders.js");

const makeResponse = (status) => new Response(JSON.stringify({ status }), {
  status,
  headers: { "Content-Type": "application/json" },
});

describe("CommandCode provider routes mock (CLI v1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mocks.resolveConnectionProxyConfig.mockResolvedValue({});
    mocks.testProxyUrl.mockResolvedValue({ ok: true });
    mocks.updateProviderConnection.mockResolvedValue(undefined);
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "commandcode-connection",
      provider: "commandcode",
      authType: "apikey",
      apiKey: "user_route_test",
      providerSpecificData: {},
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("validates a CommandCode key against /v1/generate with CLI headers", async () => {
    global.fetch.mockResolvedValue(makeResponse(200));

    const response = await validateProvider(new Request("http://localhost/api/providers/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "commandcode", apiKey: "user_route_test" }),
    }));
    const payload = await response.json();

    expect(payload).toEqual({ valid: true, error: null });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/v1/generate");
    expect(options.method).toBe("POST");
    expect(options.headers).toMatchObject({
      "Content-Type": "application/json",
      "User-Agent": "cli",
      "x-command-code-version": "1.100.1",
      "x-cli-environment": "production",
      "x-cli-surface": "cli",
      "x-taste-learning": "false",
      "x-project-slug": slugifyPath(process.cwd()),
      "Authorization": "Bearer user_route_test",
    });
    const body = JSON.parse(options.body);
    expect(body.threadId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(options.headers["x-session-id"]).toBe(body.threadId);
    expect(body.config.workingDir).toBe(process.cwd());
    expect(body.params.messages).toEqual([{ role: "user", content: [{ type: "text", text: "ping" }] }]);
  });

  it("tests a saved CommandCode connection against /v1/whoami with CLI headers", async () => {
    global.fetch.mockResolvedValue(makeResponse(200));

    const result = await testSingleConnection("commandcode-connection");

    expect(result.valid).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/v1/whoami?limits=1");
    expect(options.headers).toMatchObject({
      "User-Agent": "cli",
      "x-command-code-version": "1.100.1",
      "x-cli-environment": "production",
      "x-cli-surface": "cli",
      "x-taste-learning": "false",
      Authorization: "Bearer user_route_test",
      Accept: "application/json",
    });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "commandcode-connection",
      expect.objectContaining({ testStatus: "active", lastError: null }),
    );
  });
});
