import {
  isCallToolResult,
  isInputRequiredResult,
  isJSONRPCErrorResponse,
  isJSONRPCResultResponse,
} from '@modelcontextprotocol/server';

/** ADR-MCP-0011 MCP-NFR-OBS-0001: the closed outcome vocabulary for the
 * `mcp.request` summary line. */
export type McpOutcome = 'ok' | 'input_required' | 'is_error' | 'jsonrpc_error';

export interface McpOutcomeResult {
  outcome: McpOutcome;
  jsonrpc_code?: number;
}

/**
 * The SDK answers a POST /mcp request as SSE (`event: message\ndata:
 * {...}\n\n`), one or more frames, not a bare JSON body — see the SDK's own
 * fastify.md: "The response is a single SSE `message` event carrying the
 * `tools/list` result." Extracts the LAST `data:` frame's payload, which is
 * what decides the request's outcome for a multi-message exchange (task
 * guidance: "for SSE responses derive outcome from the final message").
 * A body with no `data:` line (a plain JSON response — the auth guard and
 * Origin/Host hooks write these directly via `reply.send()`, never SSE) is
 * returned unchanged.
 */
function last_sse_data_frame(raw: string): string {
  const dataLines = raw
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim());
  const last = dataLines.at(-1);
  return last ?? raw;
}

/**
 * Duck-typed fallback for a JSON-RPC error object whose `id` is `null` —
 * `isJSONRPCErrorResponse`'s schema requires `id: string | number` (JSON-RPC
 * 2.0 §5 allows `null` when the request id could not be determined, e.g. a
 * pre-dispatch rejection), so it returns `false` for the Origin/Host 403,
 * 405 and 429 bodies this template writes (`{jsonrpc:'2.0', id: null,
 * error: {...}}` — see origin-host-hooks.ts, mcp-http.guard.ts, and the
 * SDK's own 405 answer), even though every one of them carries a real
 * `error.code` worth reporting. Reads the code structurally instead of
 * re-validating the whole envelope.
 */
function jsonrpc_error_code(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null || !('error' in value)) {
    return undefined;
  }
  const error = value.error;
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const code = error.code;
  return typeof code === 'number' ? code : undefined;
}

/**
 * Classifies the response the /mcp route actually wrote, from the raw
 * response BODY BYTES (the route bypasses Fastify's own `reply.send()`
 * pipeline for the SDK path — see mcp.module.ts `handle_mcp_request`, which
 * writes directly to `reply.raw` — so there is no parsed Fastify payload to
 * read; see mcp-request-logger.ts for where these bytes are captured).
 *
 * A body that isn't valid JSON (an empty body, or a stream with no `data:`
 * frame), or valid JSON that matches none of the three known JSON-RPC
 * response shapes and carries no `error.code` either (the OAuth challenge
 * body `bearerAuthChallengeResponse` writes on 401, for example —
 * `{"error": "invalid_token", ...}`, a STRING `error`, not an object with a
 * `code`), falls back to `jsonrpc_error` with no code: the safe default for
 * a request that was rejected before ever reaching tool dispatch, and the
 * closest fit among the four ADR-MCP-0011 outcomes for "something other
 * than success".
 */
export function classify_mcp_response(bodyText: string): McpOutcomeResult {
  const jsonText = last_sse_data_frame(bodyText);
  let parsed: unknown;
  try {
    parsed = jsonText.length > 0 ? JSON.parse(jsonText) : undefined;
  } catch {
    return { outcome: 'jsonrpc_error' };
  }

  if (isJSONRPCErrorResponse(parsed)) {
    return { outcome: 'jsonrpc_error', jsonrpc_code: parsed.error.code };
  }

  if (isJSONRPCResultResponse(parsed)) {
    const { result } = parsed;
    if (isInputRequiredResult(result)) {
      return { outcome: 'input_required' };
    }
    if (isCallToolResult(result) && result.isError === true) {
      return { outcome: 'is_error' };
    }
    return { outcome: 'ok' };
  }

  const code = jsonrpc_error_code(parsed);
  return code !== undefined
    ? { outcome: 'jsonrpc_error', jsonrpc_code: code }
    : { outcome: 'jsonrpc_error' };
}
