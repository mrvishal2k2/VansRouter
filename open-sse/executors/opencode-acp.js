/**
 * OpenCodeAcpExecutor — routes completions through the official `opencode acp`
 * Agent Client Protocol server over stdio.
 *
 * Flow: spawn `opencode acp` in a temp cwd → initialize → session/new →
 * session/set_config_option (model) → session/prompt. Streams
 * `session/update` agent_message_chunk notifications as OpenAI SSE chunks.
 *
 * Free models need no credentials (the CLI uses its anonymous free access).
 * Permission requests from the agent are rejected so the run stays text-only.
 */

import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { BaseExecutor } from "./base.js";
import { resolveOpencodeBin } from "../shared/cliResolver.js";

const SAFE_ENV = [
  "PATH", "HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP", "SystemRoot", "WINDIR",
  "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME",
  "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_API_KEY",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS",
];

function rpc(method, params, id) {
  const msg = { jsonrpc: "2.0", method, params };
  if (id !== undefined) msg.id = id;
  return JSON.stringify(msg) + "\n";
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && typeof part === "object" && part.type === "text")
      .map((part) => String(part.text || ""))
      .join("");
  }
  if (content && typeof content === "object" && content.type === "text") {
    return String(content.text || "");
  }
  return "";
}

function buildPromptText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 1 && String(list[0]?.role || "user") === "user") {
    const only = contentText(list[0].content);
    if (only.trim()) return only;
  }
  const lines = [];
  for (const m of list) {
    const role = String(m.role || "user");
    const text = contentText(m.content);
    if (!text.trim()) continue;
    if (role === "system") lines.push(`[System]\n${text}`);
    else if (role === "assistant") lines.push(`[Assistant]\n${text}`);
    else lines.push(`[User]\n${text}`);
  }
  return lines.join("\n\n") || "(empty)";
}

function pickModelOption(configOptions, requestedModel) {
  const modelOption = (configOptions || []).find(
    (opt) => opt?.id === "model" || opt?.category === "model" || opt?.configId === "model"
  );
  if (!modelOption) return { modelOption: null, choice: null };
  const requested = String(requestedModel || "").trim();
  const clean = requested.split("/").pop();
  const choices = Array.isArray(modelOption.options) ? modelOption.options : [];
  const choice = choices.find((opt) => {
    const value = String(opt?.value || "");
    return value === requested
      || value === clean
      || value === `opencode/${clean}`
      || value.split("/").pop() === clean;
  }) || null;
  return { modelOption, choice };
}

function errorMessageOf(err) {
  const raw = String(err?.message || "protocol error");
  return raw.replace(/^Internal error:\s*/i, "");
}

export class OpenCodeAcpExecutor extends BaseExecutor {
  constructor() {
    super("opencode-acp", { id: "opencode-acp", baseUrl: "opencode://acp/stdio", noAuth: true });
  }

  buildUrl() {
    return "opencode://acp/stdio";
  }

  buildHeaders() {
    return {};
  }

  transformRequest() {
    return null;
  }

  async execute({ model, body, signal, log }) {
    const b = body ?? {};
    const messages = Array.isArray(b.messages) ? b.messages : [];
    const promptText = buildPromptText(messages);
    const bin = resolveOpencodeBin();

    log?.info?.("OPENCODE-ACP", `opencode acp → model=${model}, bin=${bin}`);

    let cancelStream;
    const sseStream = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        let controllerClosed = false;
        const emit = (data) => {
          if (!controllerClosed) controller.enqueue(enc.encode(data));
        };
        const env = Object.fromEntries(
          SAFE_ENV.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]])
        );
        const tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), "vansrouter-opencode-acp-"));
        const timeoutLimit = Math.min(
          Math.max(Number.parseInt(process.env.OPENCODE_ACP_TIMEOUT_MS || "180000", 10) || 180000, 1000),
          600000
        );

        const child = spawn(bin, ["acp"], {
          cwd: tempCwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
          shell: false,
        });

        let idCounter = 1;
        let sessionId = null;
        let promptSent = false;
        let roleEmitted = false;
        let totalText = "";
        let finished = false;
        let spawnError = null;
        let stdinClosed = false;
        let killTimer = null;
        let timeoutTimer = null;
        const pending = new Map();
        const responseId = `chatcmpl-opencode-acp-${Date.now()}`;
        const created = Math.floor(Date.now() / 1000);

        const closeController = () => {
          if (controllerClosed) return;
          controllerClosed = true;
          try { controller.close(); } catch { /* already closed */ }
        };

        const cleanup = () => {
          clearTimeout(timeoutTimer);
          clearTimeout(killTimer);
          pending.clear();
          try { fs.rmSync(tempCwd, { recursive: true, force: true }); } catch { /* best effort */ }
        };

        const terminate = () => {
          if (!child.killed) child.kill("SIGTERM");
          clearTimeout(killTimer);
          killTimer = setTimeout(() => {
            if (!child.killed) child.kill("SIGKILL");
          }, 2000);
          killTimer.unref?.();
        };

        const sendRpc = (method, params) => {
          if (stdinClosed || child.stdin.destroyed) return null;
          const id = idCounter++;
          pending.set(id, method);
          try {
            child.stdin.write(rpc(method, params, id));
          } catch {
            pending.delete(id);
          }
          return id;
        };

        const sendResult = (id, result) => {
          if (stdinClosed || child.stdin.destroyed) return;
          try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n"); } catch { /* ignore */ }
        };

        const sendError = (id, code, message) => {
          if (stdinClosed || child.stdin.destroyed) return;
          try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n"); } catch { /* ignore */ }
        };

        const finish = (error, usage = null) => {
          if (finished) return;
          finished = true;

          if (error) {
            emit(`data: ${JSON.stringify({ error: { message: String(error), type: "opencode_acp_error" } })}\n\n`);
          } else {
            if (!roleEmitted && totalText) {
              emit(`data: ${JSON.stringify({
                id: responseId, object: "chat.completion.chunk", created, model,
                choices: [{ index: 0, delta: { role: "assistant", content: totalText }, finish_reason: null }],
              })}\n\n`);
              roleEmitted = true;
            }
            const promptTokens = Number.isFinite(usage?.inputTokens) ? usage.inputTokens : Math.ceil(promptText.length / 4);
            const completionTokens = Number.isFinite(usage?.outputTokens) ? usage.outputTokens : Math.ceil(totalText.length / 4);
            const totalTokens = Number.isFinite(usage?.totalTokens) ? usage.totalTokens : promptTokens + completionTokens;
            emit(`data: ${JSON.stringify({
              id: responseId, object: "chat.completion.chunk", created, model,
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: {
                prompt_tokens: promptTokens,
                completion_tokens: completionTokens,
                total_tokens: totalTokens,
              },
            })}\n\n`);
          }
          emit("data: [DONE]\n\n");

          try {
            if (!stdinClosed) {
              stdinClosed = true;
              child.stdin.end();
            }
          } catch { /* ignore */ }
          terminate();
          cleanup();
          closeController();
        };

        child.on("error", (err) => {
          spawnError = err;
          const notFound = err.code === "ENOENT" || /not found/i.test(err.message);
          finish(notFound
            ? `OpenCode CLI not found: ${bin}. Install opencode (v2.6.7+) and ensure it is on PATH, or set CLI_OPENCODE_BIN.`
            : `OpenCode ACP spawn error: ${err.message}`);
        });

        if (signal) {
          if (signal.aborted) finish("OpenCode ACP request aborted");
          else {
            signal.addEventListener("abort", () => {
              if (!finished && sessionId && !stdinClosed && !child.stdin.destroyed) {
                try {
                  child.stdin.write(JSON.stringify({
                    jsonrpc: "2.0",
                    method: "session/cancel",
                    params: { sessionId },
                  }) + "\n");
                } catch { /* ignore */ }
              }
              finish("OpenCode ACP request aborted");
            }, { once: true });
          }
        }
        timeoutTimer = setTimeout(() => finish(`OpenCode ACP timed out after ${timeoutLimit}ms`), timeoutLimit);
        timeoutTimer.unref?.();

        let buffer = "";
        child.stdout.on("data", (chunk) => {
          buffer += chunk.toString("utf8");
          let nl;
          while ((nl = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line) continue;

            let msg;
            try { msg = JSON.parse(line); } catch { continue; }

            // Agent → client JSON-RPC requests
            if (msg.id !== undefined && msg.method && msg.result === undefined && msg.error === undefined) {
              if (msg.method === "session/request_permission") {
                const options = Array.isArray(msg.params?.options) ? msg.params.options : [];
                const reject = options.find((opt) => /reject|deny|denied/i.test(`${opt?.kind || ""} ${opt?.optionId || ""} ${opt?.name || ""}`));
                sendResult(msg.id, reject
                  ? { outcome: { outcome: "selected", optionId: reject.optionId } }
                  : { outcome: { outcome: "cancelled" } });
              } else {
                sendError(msg.id, -32601, `Method not supported: ${msg.method}`);
              }
              continue;
            }

            // Correlated responses
            if (msg.id !== undefined && !msg.method && (msg.result !== undefined || msg.error !== undefined)) {
              const method = pending.get(msg.id);
              if (!method) continue;
              pending.delete(msg.id);
              if (msg.error) {
                finish(`${method} failed: ${errorMessageOf(msg.error)}`);
                return;
              }
              if (method === "initialize") {
                sendRpc("session/new", { cwd: tempCwd, mcpServers: [] });
              } else if (method === "session/new") {
                sessionId = msg.result?.sessionId || null;
                const configOptions = msg.result?.configOptions || [];
                if (!sessionId) {
                  finish("OpenCode ACP: session/new returned no sessionId");
                  return;
                }
                const { modelOption, choice } = pickModelOption(configOptions, model);
                if (!modelOption) {
                  finish("OpenCode ACP: session/new returned no model option");
                  return;
                }
                if (!choice) {
                  finish(`OpenCode ACP model not offered: ${model}`);
                  return;
                }
                sendRpc("session/set_config_option", {
                  sessionId,
                  configId: modelOption.id || "model",
                  value: choice.value,
                });
              } else if (method === "session/set_config_option") {
                promptSent = true;
                sendRpc("session/prompt", {
                  sessionId,
                  prompt: [{ type: "text", text: promptText }],
                });
              } else if (method === "session/prompt") {
                finish(null, msg.result?.usage || null);
                return;
              }
              continue;
            }

            // Streaming notifications
            if (msg.method === "session/update") {
              const update = msg.params?.update;
              if (!update) continue;
              if (update.sessionUpdate === "agent_message_chunk") {
                const delta = contentText(update.content);
                if (delta) {
                  if (!roleEmitted) {
                    emit(`data: ${JSON.stringify({
                      id: responseId, object: "chat.completion.chunk", created, model,
                      choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
                    })}\n\n`);
                    roleEmitted = true;
                  }
                  totalText += delta;
                  emit(`data: ${JSON.stringify({
                    id: responseId, object: "chat.completion.chunk", created, model,
                    choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
                  })}\n\n`);
                }
              }
              continue;
            }
          }
        });

        child.stderr.on("data", (chunk) => {
          log?.debug?.("OPENCODE-ACP", `stderr: ${chunk.toString("utf8").slice(0, 800)}`);
        });

        child.on("close", (code) => {
          if (!finished) {
            if (code !== 0 && !spawnError) {
              finish(roleEmitted ? undefined : `OpenCode CLI exited with code ${code}`);
            } else {
              finish();
            }
          }
          cleanup();
        });

        cancelStream = () => finish("OpenCode ACP request cancelled");

        sendRpc("initialize", {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "VansRouter", version: "1.0" },
        });
      },
      cancel() {
        cancelStream?.();
      },
    });

    return {
      response: new Response(sseStream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      }),
      url: "opencode://acp/stdio",
      headers: {},
      transformedBody: { model, promptLength: promptText.length },
    };
  }
}

export { resolveOpencodeBin };
export default OpenCodeAcpExecutor;
