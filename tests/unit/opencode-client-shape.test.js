import { describe, expect, it } from "vitest";
import {
  ensureOpencodeClientShape,
  OPENCODE_CLIENT_TOOL_NAMES,
  OPENCODE_ENV_BLOCK,
} from "../../open-sse/utils/opencodeClientShape.js";

function names(tools) {
  return tools.map((tool) => tool.function?.name || tool.name);
}

describe("ensureOpencodeClientShape", () => {
  it("prepends an <env> system message and adds all required chat tools", () => {
    const body = { messages: [{ role: "user", content: "hi" }] };
    ensureOpencodeClientShape(body, "chat");

    expect(body.messages[0]).toEqual({ role: "system", content: OPENCODE_ENV_BLOCK });
    expect(body.messages[1]).toEqual({ role: "user", content: "hi" });
    expect(names(body.tools)).toEqual(OPENCODE_CLIENT_TOOL_NAMES);
    expect(body.tools[0]).toMatchObject({
      type: "function",
      function: { name: "edit", parameters: { type: "object", properties: {} } },
    });
  });

  it("appends the env block to an existing system prompt without duplicating it", () => {
    const body = {
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "hi" },
      ],
    };
    ensureOpencodeClientShape(body, "chat");
    expect(body.messages[0].content).toBe(`You are helpful.\n\n${OPENCODE_ENV_BLOCK}`);

    ensureOpencodeClientShape(body, "chat");
    expect(body.messages[0].content.match(/<env>/g)).toHaveLength(1);
  });

  it("adds the env block to a system content array", () => {
    const body = { messages: [{ role: "system", content: [{ type: "text", text: "sys" }] }] };
    ensureOpencodeClientShape(body, "chat");
    expect(body.messages[0].content).toHaveLength(2);
    expect(body.messages[0].content[1].text).toBe(OPENCODE_ENV_BLOCK);
  });

  it("does not duplicate tools the caller already declares", () => {
    const tools = OPENCODE_CLIENT_TOOL_NAMES.map((name) => ({
      type: "function",
      function: { name, description: "client", parameters: { type: "object" } },
    }));
    const body = { messages: [{ role: "user", content: "hi" }], tools };
    ensureOpencodeClientShape(body, "chat");
    expect(body.tools).toHaveLength(OPENCODE_CLIENT_TOOL_NAMES.length);
    expect(names(body.tools)).toEqual(OPENCODE_CLIENT_TOOL_NAMES);
  });

  it("uses Anthropic system/tool shapes for the claude lane", () => {
    const body = { system: "Claude system", messages: [{ role: "user", content: "hi" }] };
    ensureOpencodeClientShape(body, "claude");
    expect(body.system).toContain(OPENCODE_ENV_BLOCK);
    expect(body.tools).toHaveLength(OPENCODE_CLIENT_TOOL_NAMES.length);
    expect(body.tools[0]).toMatchObject({
      name: "edit",
      input_schema: { type: "object", properties: {} },
    });
  });

  it("uses Responses instructions/tool shapes for the responses lane", () => {
    const body = { messages: [{ role: "user", content: "hi" }] };
    ensureOpencodeClientShape(body, "responses");
    expect(body.instructions).toBe(OPENCODE_ENV_BLOCK);
    expect(body.tools).toHaveLength(OPENCODE_CLIENT_TOOL_NAMES.length);
    expect(body.tools[0]).toMatchObject({
      type: "function",
      name: "edit",
      parameters: { type: "object", properties: {} },
    });
  });
});
