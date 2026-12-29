import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import process from "node:process";
import { OpenCodeAcpExecutor, resolveOpencodeBin } from "../../open-sse/executors/opencode-acp.js";

const fixture = path.resolve("tests/fixtures/fake-opencode-acp.mjs");
const envNames = ["CLI_OPENCODE_BIN", "OPENCODE_ACP_TIMEOUT_MS", "OPENCODE_API_KEY", "SECRET_ENV"];
let savedEnv;

function readSse(text) {
  return text.split("\n\n").filter((part) => part.startsWith("data: ")).map((part) => {
    const data = part.slice(6).trim();
    return data === "[DONE]" ? data : JSON.parse(data);
  });
}

async function run(options = {}) {
  const logs = [];
  process.env.CLI_OPENCODE_BIN = options.bin || fixture;
  const result = await new OpenCodeAcpExecutor().execute({
    model: options.model || "deepseek-v4.1-flash-free",
    body: { messages: [{ role: "user", content: options.prompt || "hello" }] },
    signal: options.signal,
    log: {
      info: (_scope, message) => logs.push(message),
      debug: (_scope, message) => logs.push(message),
    },
  });
  return { events: readSse(await result.response.text()), logs };
}

function observed(logs, key) {
  return logs.filter((line) => line.includes("FAKE_OPENCODE_ACP_OBSERVED")).join("\n");
}

beforeEach(() => {
  savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  process.env.OPENCODE_ACP_TIMEOUT_MS = "1000";
  process.env.OPENCODE_API_KEY = "ambient-secret";
  process.env.SECRET_ENV = "must-not-leak";
});

afterEach(() => {
  for (const name of envNames) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
});

describe("OpenCodeAcpExecutor", () => {
  it("honors CLI_OPENCODE_BIN through the shared resolver", () => {
    process.env.CLI_OPENCODE_BIN = "/custom/opencode";
    expect(resolveOpencodeBin()).toBe("/custom/opencode");
  });

  it("uses an allowlisted environment and dedicated cwd", async () => {
    const { logs } = await run();
    const observation = observed(logs);
    expect(observation).toContain("ambient-secret");
    expect(observation).not.toContain("must-not-leak");
    expect(observation).not.toContain(process.cwd());
  });

  it("runs initialize, session/new, model selection, and session/prompt", async () => {
    const { events, logs } = await run();
    expect(observed(logs)).toContain("initialize,session/new,session/set_config_option,session/prompt");
    expect(observed(logs)).toContain('"model":"opencode/deepseek-v4.1-flash-free"');
    expect(events.filter((event) => event === "[DONE]")).toHaveLength(1);
    expect(events.map((event) => event.choices?.[0]?.delta?.content).filter(Boolean).join(""))
      .toBe("fragmented");
    expect(events.at(-2).choices[0].finish_reason).toBe("stop");
    expect(events.at(-2).usage).toMatchObject({
      prompt_tokens: 11,
      completion_tokens: 3,
      total_tokens: 14,
    });
  });

  it("accepts the provider-prefixed model alias", async () => {
    const { logs } = await run({ model: "ocacp/big-pickle" });
    expect(observed(logs)).toContain('"model":"opencode/big-pickle"');
  });

  it("handles a correlated session/prompt result", async () => {
    const { events } = await run({ prompt: "correlated" });
    expect(events.filter((event) => event === "[DONE]")).toHaveLength(1);
    expect(events.at(-2).choices[0].finish_reason).toBe("stop");
    expect(events.at(-2).usage).toMatchObject({ prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
  });

  it("surfaces a session/prompt error", async () => {
    const { events } = await run({ prompt: "error" });
    expect(events.at(-1)).toBe("[DONE]");
    expect(events.at(-2).error).toMatchObject({ type: "opencode_acp_error" });
    expect(events.at(-2).error.message).toMatch(/Free usage limit reached/);
  });

  it("rejects session/request_permission instead of granting tools", async () => {
    const { events, logs } = await run({ prompt: "permission" });
    expect(observed(logs)).toContain('"permissionOutcome":"reject"');
    expect(events.map((event) => event.choices?.[0]?.delta?.content).filter(Boolean).join(""))
      .toBe("permission-reject");
    expect(events.at(-2).choices?.[0]?.finish_reason).toBe("stop");
    expect(events.at(-2).error).toBeUndefined();
  });

  it("fails clearly when the requested model is not offered", async () => {
    const { events } = await run({ model: "not-a-real-model" });
    expect(events.at(-1)).toBe("[DONE]");
    expect(events.at(-2).error.message).toMatch(/model not offered: not-a-real-model/);
  });

  it("times out a hanging CLI and emits one DONE", async () => {
    const { events } = await run({ prompt: "hang" });
    expect(events.at(-1)).toBe("[DONE]");
    expect(events.at(-2).error.message).toMatch(/timed out after 1000ms/);
    expect(events.filter((event) => event === "[DONE]")).toHaveLength(1);
  });

  it("aborts the CLI and emits one DONE", async () => {
    const controller = new AbortController();
    const pending = run({ signal: controller.signal, prompt: "hang" });
    setTimeout(() => controller.abort(), 20);
    const { events } = await pending;
    expect(events.at(-1)).toBe("[DONE]");
    expect(events.at(-2).error.message).toBe("OpenCode ACP request aborted");
    expect(events.filter((event) => event === "[DONE]")).toHaveLength(1);
  });

  it("reports spawn errors", async () => {
    const { events } = await run({ bin: path.join("/definitely", "missing", "opencode") });
    expect(events.at(-2).error.message).toMatch(/OpenCode CLI not found/);
    expect(events.at(-1)).toBe("[DONE]");
  });
});
