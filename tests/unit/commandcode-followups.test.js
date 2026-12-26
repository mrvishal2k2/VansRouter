// Follow-up hardening ported from decolua/9router PR #6121 and PR #4691 (CommandCode).
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(() => ({ finish: vi.fn(), touch: vi.fn() })),
  appendRequestLog: vi.fn(async () => {}),
}));

const { CommandCodeExecutor, NEUTRAL_SYSTEM_PROMPT } = await import("../../open-sse/executors/commandcode.js");
const { inspectAndWrapCommandCodeResponse } = await import("../../open-sse/executors/commandcodeResponse.js");
const { openaiToCommandCodeRequest } = await import("../../open-sse/translator/request/openai-to-commandcode.js");
const { createSSETransformStreamWithLogger } = await import("../../open-sse/utils/stream.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");

const MODEL = "deepseek/deepseek-v4.1-flash";
const encode = (value) => new TextEncoder().encode(value);

function ndjsonResponse(events) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encode(JSON.stringify(event) + "\n"));
      controller.close();
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("CommandCode neutral system prompt", () => {
  const executor = new CommandCodeExecutor();

  it.each([
    [{ messages: [] }, NEUTRAL_SYSTEM_PROMPT],
    [{ messages: [], system: "   " }, NEUTRAL_SYSTEM_PROMPT],
    [{ messages: [], system: [{ type: "text", text: "" }] }, NEUTRAL_SYSTEM_PROMPT],
    [{ messages: [], system: "Be concise." }, "Be concise."],
  ])("normalizes blank/valid system prompt %#", (params, expected) => {
    const out = executor.transformRequest(MODEL, { params }, true);
    expect(out.params.system).toBe(expected);
    expect(out.params.stream).toBe(true);
  });
});

describe("CommandCode max_tokens clamp", () => {
  it.each([
    [{ max_tokens: 1000000 }, 200000],
    [{ max_output_tokens: 384000 }, 200000],
    [{ max_tokens: 200001 }, 200000],
    [{ max_tokens: 8192 }, 8192],
    [{}, 64000],
  ])("translator clamps %j to %i", (body, expected) => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [{ role: "user", content: "hi" }],
      ...body,
    }, true);
    expect(out.params.max_tokens).toBe(expected);
  });

  it("executor transformRequest clamps oversized params.max_tokens", () => {
    const out = new CommandCodeExecutor().transformRequest(MODEL, {
      params: { messages: [], max_tokens: 400000 },
    }, true);
    expect(out.params.max_tokens).toBe(200000);
  });
});

describe("CommandCode developer role", () => {
  it("hoists developer messages into params.system", () => {
    const out = openaiToCommandCodeRequest(MODEL, {
      messages: [
        { role: "developer", content: "Follow these rules." },
        { role: "user", content: "hi" },
      ],
    }, true);

    expect(out.params.system).toBe("Follow these rules.");
    expect(out.params.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ]);
  });
});

describe("CommandCode stream termination", () => {
  it("reports an empty stream before any output as a retryable 502", async () => {
    const res = await inspectAndWrapCommandCodeResponse(ndjsonResponse([{ type: "start" }]), MODEL);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error.message).toContain("no finish event");
  });

  it("reports an upfront abort event as a 502", async () => {
    const res = await inspectAndWrapCommandCodeResponse(
      ndjsonResponse([{ type: "start" }, { type: "abort" }]),
      MODEL,
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe(502);
    expect((await res.json()).error.message).toContain("upstream aborted the stream");
  });

  it("errors a stream cut after partial output instead of ending cleanly", async () => {
    const res = await inspectAndWrapCommandCodeResponse(
      ndjsonResponse([{ type: "start" }, { type: "text-delta", text: "partial" }]),
      MODEL,
    );
    expect(res.ok).toBe(true);
    await expect(res.text()).rejects.toThrow("no finish event");
  });

  it("keeps a complete stream successful with its sentinel", async () => {
    const res = await inspectAndWrapCommandCodeResponse(
      ndjsonResponse([
        { type: "start" },
        { type: "text-delta", text: "hello" },
        { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1 } },
      ]),
      MODEL,
    );
    expect(res.ok).toBe(true);
    const text = await res.text();
    expect(text).toContain("hello");
    expect(text).toContain("data: [DONE]");
  });
});

describe("CommandCode translated stream termination", () => {
  it("emits exactly one data: [DONE] for OpenAI Chat Completions clients", async () => {
    const transform = createSSETransformStreamWithLogger(
      FORMATS.COMMANDCODE, FORMATS.OPENAI, "commandcode", null, null, MODEL,
    );
    const input = [
      `data: ${JSON.stringify({ id: "chatcmpl-x", object: "chat.completion.chunk", created: 1, model: MODEL, choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }] })}`,
      "",
      `data: ${JSON.stringify({ id: "chatcmpl-x", object: "chat.completion.chunk", created: 1, model: MODEL, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}`,
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    const body = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encode(input));
        controller.close();
      },
    })).body.pipeThrough(transform);
    const text = await new Response(body).text();

    expect(text).toContain('"content":"hi"');
    expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
  });
});
