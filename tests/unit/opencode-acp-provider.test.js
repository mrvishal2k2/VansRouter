import { describe, expect, it } from "vitest";
import registryEntry from "../../open-sse/providers/registry/opencode-acp.js";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { getExecutor, hasSpecializedExecutor, OpenCodeAcpExecutor } from "../../open-sse/executors/index.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { resolveProviderAlias, parseModel } from "../../open-sse/services/model.js";
import { FREE_PROVIDERS } from "../../src/shared/constants/providers.js";
import { isValidModel } from "../../src/shared/constants/models.js";

describe("opencode-acp provider registration", () => {
  it("registers as a free no-auth provider with alias ocacp", () => {
    expect(registryEntry).toMatchObject({
      id: "opencode-acp",
      alias: "ocacp",
      uiAlias: "ocacp",
      category: "free",
      noAuth: true,
      authType: "none",
      authModes: ["none"],
    });
    expect(FREE_PROVIDERS["opencode-acp"]).toMatchObject({ id: "opencode-acp", alias: "ocacp", noAuth: true });
    expect(PROVIDERS["opencode-acp"]).toBeDefined();
  });

  it("resolves ocacp/model to the opencode-acp provider", () => {
    expect(resolveProviderAlias("ocacp")).toBe("opencode-acp");
    expect(parseModel("ocacp/deepseek-v4.1-flash-free")).toMatchObject({
      provider: "opencode-acp",
      model: "deepseek-v4.1-flash-free",
      providerAlias: "ocacp",
    });
    expect(isValidModel("ocacp", "deepseek-v4.1-flash-free")).toBe(true);
    expect(isValidModel("opencode-acp", "big-pickle")).toBe(true);
  });

  it("wires the ACP executor and model capabilities", () => {
    expect(hasSpecializedExecutor("opencode-acp")).toBe(true);
    expect(getExecutor("opencode-acp")).toBeInstanceOf(OpenCodeAcpExecutor);
    expect(getCapabilitiesForModel("opencode-acp", "deepseek-v4.1-flash-free")).toMatchObject({
      vision: true,
      reasoning: true,
      contextWindow: 330000,
      maxOutput: 128000,
    });
    expect(getCapabilitiesForModel("ocacp", "mimo-v2.6-flash-free")).toMatchObject({
      vision: true,
      reasoning: true,
    });
  });
});
