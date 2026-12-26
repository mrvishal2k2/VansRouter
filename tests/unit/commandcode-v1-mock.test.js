// Mocked end-to-end CommandCode request through VansRouter's translator + executor.
// Simulates upstream /v1/generate with CLI 1.100.1 headers and NDJSON responses
// (request shape and live endpoint verified 2026-12-26).
import { describe, it, expect, beforeEach, vi } from "vitest";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { CommandCodeExecutor } = await import("../../open-sse/executors/commandcode.js");
const { openaiToCommandCodeRequest } = await import("../../open-sse/translator/request/openai-to-commandcode.js");
const { slugifyPath } = await import("../../open-sse/shared/commandCodeHeaders.js");

const MODEL = "deepseek/deepseek-v4.1-flash";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function ndjsonResponse(events, status = 200) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "Content-Type": "application/x-ndjson" } });
}

describe("CommandCode v1 mocked upstream", () => {
  beforeEach(() => fetchMock.mockReset());

  it("posts the CLI v1.100.1 request shape to /v1/generate and converts the response stream", async () => {
    fetchMock.mockResolvedValueOnce(ndjsonResponse([
      { type: "start" },
      { type: "text-start", id: "t1" },
      { type: "text-delta", text: "Hello from mocked /v1/generate" },
      { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 4, outputTokens: 6 } },
    ]));

    const translated = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "hi" },
      ],
      max_tokens: 42,
      temperature: 0.2,
    }, true, { _clientSessionId: "mock-conv-1" });

    const result = await new CommandCodeExecutor().execute({
      model: MODEL,
      body: translated,
      stream: true,
      credentials: { apiKey: "user_mock_key" },
      log: { debug: vi.fn() },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.commandcode.ai/v1/generate");
    expect(options.method).toBe("POST");
    expect(options.provider).toBe("commandcode");

    expect(options.headers).toMatchObject({
      "Content-Type": "application/json",
      "User-Agent": "cli",
      "x-command-code-version": "1.100.1",
      "x-cli-environment": "production",
      "x-cli-surface": "cli",
      "x-taste-learning": "false",
      "x-project-slug": slugifyPath(process.cwd()),
      "x-session-id": translated.threadId,
      "Authorization": "Bearer user_mock_key",
      "Accept": "text/event-stream",
    });
    expect(translated.threadId).toMatch(UUID_RE);
    expect(options.headers["x-session-id"]).toBe(translated.threadId);

    const sent = JSON.parse(options.body);
    expect(sent).toMatchObject({
      threadId: translated.threadId,
      memory: null,
      taste: null,
      skills: null,
      permissionMode: "standard",
      config: {
        workingDir: process.cwd(),
        environment: process.platform,
      },
      params: {
        model: MODEL,
        stream: true,
        max_tokens: 42,
        temperature: 0.2,
        system: "Be brief.",
      },
    });
    expect(sent.params.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ]);

    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("content-type")).toBe("text/event-stream");
    const text = await result.response.text();
    expect(text).toContain("Hello from mocked /v1/generate");
    expect(text).toContain("data: [DONE]");
  });

  it("passes through an upstream 403 plan restriction without retrying", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      error: {
        message: "The $1 Go plan can only be used in the Command Code harness",
        code: "upgrade_required",
      },
    }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    }));

    const translated = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
    }, true, { _clientSessionId: "mock-conv-2" });

    const result = await new CommandCodeExecutor().execute({
      model: MODEL,
      body: translated,
      stream: true,
      credentials: { apiKey: "user_go_plan" },
      log: { debug: vi.fn() },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.response.status).toBe(403);
    expect(await result.response.text()).toContain("$1 Go plan");
  });
});
