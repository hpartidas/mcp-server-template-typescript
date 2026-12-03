import {
  build_mcp_test_app,
  type McpTestHarness,
} from './support/mcp-test-app';
import { WIDGET_A_ID } from './support/fixtures';

const JSON_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

function tools_call_payload(id = WIDGET_A_ID): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'widgets.get', arguments: { id } },
  });
}

describe('MCP security (ADR-MCP-0001)', () => {
  let harness: McpTestHarness;

  beforeEach(async () => {
    harness = await build_mcp_test_app();
    harness.repository.seed(WIDGET_A_ID, 'gizmo', 'user:user-a');
  });

  afterEach(async () => {
    await harness.close();
  });

  describe('Origin/Host validation [MCP-NFR-SEC-0001]', () => {
    it('rejects a disallowed Origin with 403 and never reaches a tool', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          ...JSON_HEADERS,
          authorization: `Bearer ${token}`,
          origin: 'https://evil.example',
        },
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(403);
    });

    it('rejects a disallowed Host with 403', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
      });
      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          ...JSON_HEADERS,
          authorization: `Bearer ${token}`,
          host: 'rebound.example',
        },
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(403);
    });

    it('allows an allowed Origin through to authentication', async () => {
      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: { ...JSON_HEADERS, origin: 'http://localhost' },
        payload: tools_call_payload(),
      });

      // No token supplied — must fail on AUTH (401), never on Origin (403).
      expect(response.statusCode).toBe(401);
    });

    it('allows a request with no Origin header through (non-browser MCP clients)', async () => {
      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: JSON_HEADERS,
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(401); // fails on auth, not Origin
    });
  });

  describe('Bearer token verification', () => {
    it('rejects a missing token with 401 and a resource_metadata challenge [MCP-FR-0006]', async () => {
      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: JSON_HEADERS,
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toMatch(/^Bearer/);
      expect(response.headers['www-authenticate']).toMatch(
        /resource_metadata=/
      );
    });

    it('rejects a malformed token with 401', async () => {
      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: { ...JSON_HEADERS, authorization: 'Bearer not-a-jwt' },
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(401);
    });

    it('rejects a token signed by a different key (foreign issuer key) with 401', async () => {
      const { mint_foreign_signed_token } =
        await import('./support/test-tokens');
      const { TEST_ISSUER, TEST_RESOURCE_URL } =
        await import('./support/mcp-test-app');
      const foreignToken = await mint_foreign_signed_token({
        issuer: TEST_ISSUER,
        audience: TEST_RESOURCE_URL,
        sub: 'user-a',
        scope: 'widgets:read',
      });

      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: { ...JSON_HEADERS, authorization: `Bearer ${foreignToken}` },
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(401);
    });

    it('rejects a token minted for a different audience with 401', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
        audience: 'http://a-different-server.example/mcp',
      });

      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(401);
    });

    it('rejects an expired token with 401 error="invalid_token" [MCP-FR-0006]', async () => {
      const token = await harness.mintToken({
        sub: 'user-a',
        scope: 'widgets:read',
        expiresInSeconds: -10,
      });

      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toMatch(
        /error="invalid_token"/
      );
    });

    it('rejects a token missing the required tool scope with 403 insufficient_scope', async () => {
      const token = await harness.mintToken({ sub: 'user-a', scope: '' });

      const response = await harness.fastify.inject({
        method: 'POST',
        url: '/mcp',
        headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
        payload: tools_call_payload(),
      });

      expect(response.statusCode).toBe(403);
      expect(response.headers['www-authenticate']).toMatch(
        /insufficient_scope/
      );
    });
  });

  describe('rate limiting, keyed by caller + Mcp-Method', () => {
    it('returns 429 once the per-caller/method limit is exceeded', async () => {
      const token = await harness.mintToken({
        sub: 'rate-limited-user',
        scope: 'widgets:read',
      });
      const { MCP_RATE_LIMIT_MAX } = await import('@/mcp/auth/mcp-http.guard');

      let lastStatus = 0;
      for (let i = 0; i < MCP_RATE_LIMIT_MAX + 1; i++) {
        const response = await harness.fastify.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...JSON_HEADERS,
            authorization: `Bearer ${token}`,
            'mcp-method': 'tools/call',
          },
          payload: tools_call_payload(),
        });
        lastStatus = response.statusCode;
      }

      expect(lastStatus).toBe(429);
    });
  });
});
