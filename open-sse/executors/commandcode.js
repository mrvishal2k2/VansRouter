import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { buildCommandCodeHeaders } from "../shared/commandCodeHeaders.js";
import { inspectAndWrapCommandCodeResponse, parseCommandCodeError } from "./commandcodeResponse.js";

export const NEUTRAL_SYSTEM_PROMPT = ".";

function isBlankSystem(system) {
  if (Array.isArray(system)) return !system.some((block) => !isBlankSystem(block?.text ?? block));
  return typeof system !== "string" || !system.trim();
}

/**
 * CommandCodeExecutor — talks to https://api.commandcode.ai/v1/generate
 *
 * Auth: Bearer <user_xxx> API key (stored as the connection's apiKey).
 * Sends the official CLI's header set (shared/commandCodeHeaders.js); `x-session-id`
 * matches the body's conversation-stable threadId.
 */
export class CommandCodeExecutor extends BaseExecutor {
  constructor() {
    super("commandcode", PROVIDERS.commandcode);
  }

  transformRequest(model, body, stream, credentials) {
    if (!body || typeof body !== "object") return body || {};
    if (body.params) {
      body.params.stream = true;
      if (isBlankSystem(body.params.system)) body.params.system = NEUTRAL_SYSTEM_PROMPT;
      if (typeof body.params.max_tokens === "number" && body.params.max_tokens > 200000) {
        body.params.max_tokens = 200000;
      }
    } else {
      body.stream = true;
    }
    return body;
  }

  buildHeaders(credentials, stream = true, url, model, transformedBody) {
    return buildCommandCodeHeaders({
      apiKey: credentials?.apiKey || credentials?.accessToken,
      sessionId: transformedBody?.threadId,
      accept: stream ? "text/event-stream" : null,
    });
  }

  async execute(opts) {
    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const result = await super.execute(opts);
      if (!result?.response?.ok || !result.response.body) return result;

      const wrappedResponse = await inspectAndWrapCommandCodeResponse(result.response, opts.model);
      // An in-band error event arrives as HTTP 200 + NDJSON error, so the base
      // executor's status retry never sees it; retry the transient ones here.
      if (!wrappedResponse.ok && attempt < maxRetries) {
        const { status } = wrappedResponse;
        if (status === 502 || status === 503 || status === 504) {
          opts.log?.debug?.("RETRY", `CommandCode upstream returned status ${status}, retrying ${attempt + 1}/${maxRetries}...`);
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
      }

      result.response = wrappedResponse;
      return result;
    }
  }

  parseError(response, bodyText) {
    let parsed = null;
    try { parsed = JSON.parse(bodyText || "{}"); } catch { parsed = null; }
    const errObj = parsed?.error || parsed;
    const msg = errObj?.message || parsed?.message || bodyText || response.statusText;
    const status = Number(errObj?.code || errObj?.statusCode || response.status) || response.status;
    return { status, message: msg || `CommandCode upstream error: ${response.status}` };
  }
}

export { inspectAndWrapCommandCodeResponse, parseCommandCodeError };
