import { classify_mcp_response } from './mcp-request-outcome';

describe('classify_mcp_response (ADR-MCP-0011 MCP-NFR-OBS-0001)', () => {
  it('classifies a successful tool result as ok', () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: 'hi' }] },
    });

    expect(classify_mcp_response(body)).toEqual({ outcome: 'ok' });
  });

  it('classifies an input_required result as input_required', () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { resultType: 'input_required', requestId: 'r-1' },
    });

    expect(classify_mcp_response(body)).toEqual({ outcome: 'input_required' });
  });

  it('classifies a CallToolResult with isError: true as is_error', () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [{ type: 'text', text: 'widget not found' }],
        isError: true,
      },
    });

    expect(classify_mcp_response(body)).toEqual({ outcome: 'is_error' });
  });

  it('classifies a CallToolResult with isError: false as ok (not is_error)', () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
      },
    });

    expect(classify_mcp_response(body)).toEqual({ outcome: 'ok' });
  });

  it('classifies a well-formed JSON-RPC error response (numeric id) as jsonrpc_error with its code', () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32602, message: 'Invalid params' },
    });

    expect(classify_mcp_response(body)).toEqual({
      outcome: 'jsonrpc_error',
      jsonrpc_code: -32602,
    });
  });

  it('reads the real code from a JSON-RPC error response whose id is null (405/403/429 shape)', () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: 'Method not allowed.' },
    });

    expect(classify_mcp_response(body)).toEqual({
      outcome: 'jsonrpc_error',
      jsonrpc_code: -32000,
    });
  });

  it('falls back to jsonrpc_error with no code for a non-JSON-RPC body whose error is a plain string (the 401 OAuth challenge shape)', () => {
    const body = JSON.stringify({
      error: 'invalid_token',
      error_description: 'Missing Authorization header',
    });

    expect(classify_mcp_response(body)).toEqual({ outcome: 'jsonrpc_error' });
  });

  it('falls back to jsonrpc_error with no code for an object with an error object that has no code', () => {
    const body = JSON.stringify({ error: { message: 'no code here' } });

    expect(classify_mcp_response(body)).toEqual({ outcome: 'jsonrpc_error' });
  });

  it('falls back to jsonrpc_error with no code when error.code is present but not a number', () => {
    const body = JSON.stringify({ error: { code: 'not-a-number' } });

    expect(classify_mcp_response(body)).toEqual({ outcome: 'jsonrpc_error' });
  });

  it('falls back to jsonrpc_error with no code for an object with no error key at all', () => {
    expect(classify_mcp_response(JSON.stringify({ ok: true }))).toEqual({
      outcome: 'jsonrpc_error',
    });
  });

  it('falls back to jsonrpc_error with no code for a JSON value that is not an object (a bare string)', () => {
    expect(classify_mcp_response(JSON.stringify('just a string'))).toEqual({
      outcome: 'jsonrpc_error',
    });
  });

  it('falls back to jsonrpc_error with no code for a JSON null literal', () => {
    expect(classify_mcp_response('null')).toEqual({ outcome: 'jsonrpc_error' });
  });

  it('falls back to jsonrpc_error with no code for invalid JSON', () => {
    expect(classify_mcp_response('not json at all {')).toEqual({
      outcome: 'jsonrpc_error',
    });
  });

  it('falls back to jsonrpc_error with no code for an empty body', () => {
    expect(classify_mcp_response('')).toEqual({ outcome: 'jsonrpc_error' });
  });

  it('extracts the LAST data: frame of an SSE-framed body and classifies that', () => {
    const first = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { resultType: 'input_required', requestId: 'r-1' },
    });
    const last = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: 'done' }] },
    });
    const sse = `event: message\ndata: ${first}\n\nevent: message\ndata: ${last}\n\n`;

    expect(classify_mcp_response(sse)).toEqual({ outcome: 'ok' });
  });
});
