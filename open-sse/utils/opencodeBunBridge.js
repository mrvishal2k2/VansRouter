/**
 * Node-side manager for the experimental Bun fetch bridge.
 *
 * In production the app runs on Node, whose fetch/TLS fingerprint is refused by
 * OpenCode's free lane. A small Bun child process exposes the same request
 * forwarding over localhost so those requests leave through Bun's fetch.
 */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveBunBin } from "../shared/cliResolver.js";
import { dbg } from "./debugLog.js";

let bridgePromise = null;
let bridgeChild = null;

function childScriptPath() {
  const override = (process.env.OPENCODE_BUN_BRIDGE_CHILD || "").trim();
  if (override) return override;
  return fileURLToPath(new URL("./opencodeBunBridgeChild.mjs", import.meta.url));
}

function headersToObject(headers) {
  if (!headers) return {};
  if (headers instanceof Headers) return Object.fromEntries(headers.entries());
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return { ...headers };
}

async function startBridge() {
  if (process.env.OPENCODE_BUN_BRIDGE === "0") return null;
  if (typeof process.versions?.bun === "string") return { mode: "inproc" };
  // Keep existing unit tests on their stubbed-fetch path unless they opt in.
  if (process.env.NODE_ENV === "test" && !process.env.CLI_BUN_BIN && !process.env.BUN_BIN && !process.env.OPENCODE_BUN_BRIDGE_CHILD) {
    return null;
  }
  const bin = resolveBunBin();
  const script = childScriptPath();
  return await new Promise((resolve) => {
    let settled = false;
    const child = spawn(bin, [script], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, OPENCODE_BUN_BRIDGE: "1" },
      shell: false,
    });
    bridgeChild = child;
    let stdout = "";
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      bridgeChild = null;
      resolve(null);
    }, 5000);
    timer.unref?.();

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      const match = stdout.match(/PORT (\d+)/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ mode: "sidecar", port: Number(match[1]) });
      }
    });
    child.stderr.on("data", (chunk) => {
      dbg("PROXY", `opencode bun bridge stderr: ${chunk.toString("utf8").slice(0, 200)}`);
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bridgeChild = null;
      dbg("PROXY", `opencode bun bridge unavailable: ${err.message}`);
      resolve(null);
    });
    child.on("exit", () => {
      bridgeChild = null;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    });
  });
}

export async function getOpencodeBunBridge() {
  if (!bridgePromise) bridgePromise = startBridge();
  const bridge = await bridgePromise;
  if (!bridge) bridgePromise = null;
  return bridge;
}

export function stopOpencodeBunBridge() {
  try { bridgeChild?.kill("SIGTERM"); } catch { /* ignore */ }
  bridgeChild = null;
  bridgePromise = null;
}

export async function opencodeBunFetch(url, options = {}, proxyUrl = null) {
  const bridge = await getOpencodeBunBridge();
  if (!bridge) return null;

  const method = options.method || "GET";
  const headers = headersToObject(options.headers);
  if (bridge.mode === "inproc") {
    const init = { method, headers, body: options.body, signal: options.signal };
    if (proxyUrl) init.proxy = proxyUrl;
    return await fetch(url, init);
  }

  const response = await fetch(`http://127.0.0.1:${bridge.port}/fetch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url,
      method,
      headers,
      body: options.body ?? null,
      proxy: proxyUrl || undefined,
    }),
    signal: options.signal,
  });
  if (response.headers.get("x-opencode-bridge-error") === "1") {
    let message = "opencode bun bridge fetch failed";
    try {
      const payload = await response.json();
      message = payload?.error?.message || message;
    } catch { /* ignore */ }
    throw new Error(message);
  }
  return response;
}
