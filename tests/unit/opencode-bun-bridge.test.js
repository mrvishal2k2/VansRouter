import { describe, expect, it, beforeEach, afterEach } from "vitest";
import path from "node:path";
import process from "node:process";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { stopOpencodeBunBridge } from "../../open-sse/utils/opencodeBunBridge.js";
import { resolveBunBin } from "../../open-sse/shared/cliResolver.js";

const bridgeFixture = path.resolve("tests/fixtures/fake-bun-bridge.mjs");

beforeEach(() => {
  process.env.CLI_BUN_BIN = process.execPath;
  process.env.OPENCODE_BUN_BRIDGE_CHILD = bridgeFixture;
});

afterEach(() => {
  stopOpencodeBunBridge();
  delete process.env.CLI_BUN_BIN;
  delete process.env.OPENCODE_BUN_BRIDGE_CHILD;
});

describe("opencode Bun bridge", () => {
  it("honors CLI_BUN_BIN", () => {
    process.env.CLI_BUN_BIN = "/custom/bun";
    expect(resolveBunBin()).toBe("/custom/bun");
  });

  it("routes provider=opencode requests through the bridge", async () => {
    const response = await proxyAwareFetch(
      "https://opencode.ai/zen/v1/chat/completions",
      {
        method: "POST",
        provider: "opencode",
        headers: { "content-type": "application/json", "x-opencode-client": "cli" },
        body: '{"hello":"world"}',
      },
      null,
    );
    expect(response.status).toBe(200);
    const echoed = await response.json();
    expect(echoed).toMatchObject({
      url: "https://opencode.ai/zen/v1/chat/completions",
      method: "POST",
      body: '{"hello":"world"}',
    });
    expect(echoed.headers).toMatchObject({ "x-opencode-client": "cli" });
    expect(echoed.proxy).toBeUndefined();
  });

  it("passes the resolved proxy URL to the Bun bridge", async () => {
    const response = await proxyAwareFetch(
      "https://opencode.ai/zen/v1/chat/completions",
      { method: "POST", provider: "opencode", body: "{}" },
      { connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.example:8080" },
    );
    const echoed = await response.json();
    expect(echoed.proxy).toBe("http://proxy.example:8080");
  });

  it("streams bridged response bodies", async () => {
    const response = await proxyAwareFetch(
      "https://opencode.ai/stream",
      { method: "POST", provider: "opencode", body: "{}" },
      null,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const text = await response.text();
    expect(text).toContain('"chunk":1');
    expect(text).toContain('"chunk":2');
  });

  it("keeps fail-closed proxy behavior and raw direct failures", async () => {
    await expect(proxyAwareFetch(
      "https://opencode.ai/fail",
      { method: "POST", provider: "opencode", body: "{}" },
      { connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.example:8080" },
    )).rejects.toThrow(/Proxy required but failed.*bridge boom/);

    await expect(proxyAwareFetch(
      "https://opencode.ai/fail",
      { method: "POST", provider: "opencode", body: "{}" },
      null,
    )).rejects.toThrow(/bridge boom/);
  });
});
