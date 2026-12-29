#!/usr/bin/env node
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin });
const methods = [];
let currentModel = "opencode/big-pickle";
let finishPrompt = null;
let waitingPermission = null;

const writeJson = (value, fragmented = false) => {
  const output = JSON.stringify(value) + "\n";
  if (fragmented) {
    process.stdout.write(output.slice(0, 9));
    setTimeout(() => process.stdout.write(output.slice(9)), 1);
  } else {
    process.stdout.write(output);
  }
};

const configOptions = () => [{
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: currentModel,
  options: [
    { value: "opencode/big-pickle", name: "OpenCode / Big Pickle" },
    { value: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash 1214 Free" },
  ],
}];

const observe = (extra = {}) => {
  process.stderr.write(`FAKE_OPENCODE_ACP_OBSERVED ${JSON.stringify({
    cwd: process.cwd(),
    secret: process.env.SECRET_ENV,
    apiKey: process.env.OPENCODE_API_KEY,
    methods: methods.join(","),
    model: currentModel,
    ...extra,
  })}\n`);
};

const emitChunk = (sessionId, text) => writeJson({
  jsonrpc: "2.0",
  method: "session/update",
  params: {
    sessionId,
    update: {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    },
  },
}, true);

const finish = (requestId, result) => {
  if (finishPrompt) finishPrompt();
  writeJson({ jsonrpc: "2.0", id: requestId, result });
};

rl.on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method) methods.push(request.method);

  if (request.method === "initialize") {
    writeJson({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: "OpenCode", version: "fake" },
      },
    });
  } else if (request.method === "session/new") {
    writeJson({ jsonrpc: "2.0", id: request.id, result: { sessionId: "fake-session", configOptions: configOptions() } });
  } else if (request.method === "session/set_config_option") {
    const option = request.params?.configId === "model"
      ? configOptions()[0].options.find((candidate) => candidate.value === request.params.value)
      : null;
    if (option) currentModel = option.value;
    writeJson({ jsonrpc: "2.0", id: request.id, result: { configOptions: configOptions() } });
  } else if (request.method === "session/prompt") {
    const text = request.params?.prompt?.[0]?.text || "";
    observe({ prompt: text });
    if (text === "hang") {
      finishPrompt = () => process.exit(0);
      return;
    }
    if (text === "error") {
      writeJson({
        jsonrpc: "2.0",
        id: request.id,
        error: {
          code: -32603,
          message: "Internal error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.",
          data: { service: "session", errorName: "provider.free-limit", status: 429, retryAfterMs: 4200000 },
        },
      });
      return;
    }
    if (text === "permission") {
      waitingPermission = request.id;
      writeJson({
        jsonrpc: "2.0",
        id: 900,
        method: "session/request_permission",
        params: {
          sessionId: request.params.sessionId,
          options: [
            { optionId: "allow", name: "Allow once", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      });
      return;
    }
    if (text === "correlated") {
      setTimeout(() => finish(request.id, {
        stopReason: "end_turn",
        usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
      }), 5);
      return;
    }
    emitChunk(request.params.sessionId, "frag");
    setTimeout(() => emitChunk(request.params.sessionId, "mented"), 10);
    setTimeout(() => finish(request.id, {
      stopReason: "end_turn",
      usage: { inputTokens: 11, outputTokens: 3, totalTokens: 14 },
    }), 25);
  } else if (request.method === "session/cancel") {
    process.stderr.write("FAKE_OPENCODE_ACP_CANCEL\n");
  } else if (request.id === 900 && request.result) {
    const outcome = request.result?.outcome?.outcome === "selected"
      ? request.result.outcome.optionId
      : request.result?.outcome?.outcome || "cancelled";
    observe({ permissionOutcome: outcome });
    const promptId = waitingPermission;
    waitingPermission = null;
    emitChunk("fake-session", `permission-${outcome}`);
    setTimeout(() => finish(promptId, {
      stopReason: "end_turn",
      usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 },
    }), 5);
  }
});

process.stdin.on("end", () => {
  process.exit(0);
});
