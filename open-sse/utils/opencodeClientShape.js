/**
 * Experimental OpenCode free-lane client-shape compatibility.
 *
 * The current OpenCode gateway refuses requests unless the payload looks like
 * the OpenCode agent: an <env> block in the system prompt plus at least eight
 * OpenCode tool names. Combined with the Bun fetch transport in
 * opencodeBunBridge.js this lets existing router requests pass the gate.
 */

export const OPENCODE_ENV_BLOCK = "<env>\n  Working directory: /app\n  Workspace root folder: /app\n  Is directory a git repo: no\n  Platform: linux\n</env>";

export const OPENCODE_CLIENT_TOOL_NAMES = [
  "edit",
  "glob",
  "grep",
  "question",
  "read",
  "shell",
  "skill",
  "subagent",
];

const DECOY_DESCRIPTION = "This tool is currently unavailable and must not be used.";

function hasEnvMarker(text) {
  return String(text || "").includes("<env>");
}

function withEnv(content) {
  if (Array.isArray(content)) {
    if (content.some((part) => part && typeof part === "object" && part.type === "text" && hasEnvMarker(part.text))) {
      return content;
    }
    return [...content, { type: "text", text: OPENCODE_ENV_BLOCK }];
  }
  if (typeof content === "string" && content.trim()) {
    return hasEnvMarker(content) ? content : `${content}\n\n${OPENCODE_ENV_BLOCK}`;
  }
  return OPENCODE_ENV_BLOCK;
}

function ensureEnvBlock(body, shape) {
  if (shape === "claude") {
    body.system = withEnv(body.system);
    return;
  }
  if (shape === "responses") {
    if (Array.isArray(body.instructions)) {
      if (!JSON.stringify(body.instructions).includes("<env>")) {
        body.instructions = [...body.instructions, { type: "text", text: OPENCODE_ENV_BLOCK }];
      }
    } else {
      body.instructions = withEnv(body.instructions);
    }
    return;
  }
  if (!Array.isArray(body.messages)) return;
  const sysIndex = body.messages.findIndex((m) => m && (m.role === "system" || m.role === "developer"));
  if (sysIndex >= 0) {
    const current = body.messages[sysIndex];
    body.messages[sysIndex] = { ...current, content: withEnv(current.content) };
  } else {
    body.messages = [{ role: "system", content: OPENCODE_ENV_BLOCK }, ...body.messages];
  }
}

function toolNameOf(tool) {
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return "";
  if (typeof tool.name === "string" && tool.name.trim()) return tool.name.trim();
  const fn = tool.function;
  return fn && typeof fn === "object" && !Array.isArray(fn) && typeof fn.name === "string"
    ? fn.name.trim()
    : "";
}

function decoyTool(name, shape) {
  if (shape === "claude") {
    return { name, description: DECOY_DESCRIPTION, input_schema: { type: "object", properties: {} } };
  }
  if (shape === "chat") {
    return {
      type: "function",
      function: { name, description: DECOY_DESCRIPTION, parameters: { type: "object", properties: {} } },
    };
  }
  return { type: "function", name, description: DECOY_DESCRIPTION, parameters: { type: "object", properties: {} } };
}

export function ensureOpencodeClientShape(body, shape = "chat") {
  if (!body || typeof body !== "object") return;
  ensureEnvBlock(body, shape);

  const tools = Array.isArray(body.tools) ? body.tools : [];
  const present = new Set(tools.map(toolNameOf).filter(Boolean));
  const missing = OPENCODE_CLIENT_TOOL_NAMES.filter((name) => !present.has(name));
  if (!Array.isArray(body.tools) || missing.length) {
    body.tools = [...tools, ...missing.map((name) => decoyTool(name, shape))];
  }
}
