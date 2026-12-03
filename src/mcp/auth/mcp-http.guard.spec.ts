import type { ThrottlerStorage } from '@nestjs/throttler';
import {
  generateKeyPair,
  SignJWT,
  type JWTVerifyGetKey,
  type KeyLike,
} from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthInfo } from '@modelcontextprotocol/server';

import { type ConfigService } from '@/config/config.service';

import {
  JwksTokenVerifier,
  type AuthInfoWithActor,
} from './jwks-token.verifier';
import { McpHttpGuard, NOT_LINKED_BODY } from './mcp-http.guard';

const ISSUER = 'https://issuer.example.test';
const AUDIENCE = 'https://mcp.example.test/mcp';

class TestVerifier extends JwksTokenVerifier {
  constructor(
    config: ConfigService,
    private readonly publicKey: KeyLike
  ) {
    super(config);
  }
  protected override create_key_set(): JWTVerifyGetKey {
    return () => Promise.resolve(this.publicKey);
  }
}

function make_config(
  overrides: Partial<{
    authRequiredScopes: string[];
    mcpResourceUrl: string;
    authTenantClaim: string;
  }> = {}
): ConfigService {
  return {
    config: {
      authIssuer: ISSUER,
      authJwksUrl: `${ISSUER}/jwks.json`,
      mcpResourceUrl: AUDIENCE,
      authRequiredScopes: [],
      authRequireAtJwtTyp: true,
      ...overrides,
    },
  } as unknown as ConfigService;
}

async function sign(
  privateKey: KeyLike,
  sub: string,
  scope = '',
  extra: Record<string, unknown> = {},
  audience = AUDIENCE
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ scope, ...extra })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(audience)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(privateKey);
}

type CapturingReply = FastifyReply & {
  body: unknown;
  statusCode?: number;
  sentHeaders: Record<string, string>;
};

function make_reply(): CapturingReply {
  const reply = {
    statusCode: undefined as number | undefined,
    body: undefined as unknown,
    sentHeaders: {} as Record<string, string>,
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    headers(values: Record<string, string>) {
      Object.assign(reply.sentHeaders, values);
      return reply;
    },
    send(payload: unknown) {
      reply.body = payload;
      return reply;
    },
  };
  return reply as unknown as CapturingReply;
}

function make_request(
  headers: Record<string, string | string[]>
): FastifyRequest {
  return { headers } as unknown as FastifyRequest;
}

function make_storage(record: {
  isBlocked: boolean;
  timeToBlockExpire: number;
}): ThrottlerStorage {
  return {
    increment: jest.fn().mockResolvedValue({
      totalHits: 1,
      timeToExpire: 60,
      ...record,
    }),
  };
}

/** The verified AuthInfo the guard passed on, or undefined when it answered
 * the request itself. */
async function auth_of(
  guard: McpHttpGuard,
  request: FastifyRequest,
  reply: FastifyReply
): Promise<AuthInfo | undefined> {
  return (await guard.handle(request, reply))?.authInfo;
}

describe('McpHttpGuard', () => {
  it('returns AuthInfo and does not touch the reply on a valid request under the limit', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
    const guard = new McpHttpGuard(make_config(), verifier, storage);
    const token = await sign(privateKey, 'user-a', 'widgets:read');
    const reply = make_reply();

    const authInfo = await auth_of(
      guard,
      make_request({
        authorization: `Bearer ${token}`,
        'mcp-method': 'tools/call',
      }),
      reply
    );

    expect(authInfo?.clientId).toBe('user-a');
    expect(reply.statusCode).toBeUndefined();
  });

  it('writes a 401 challenge and returns undefined for a missing token', async () => {
    const { publicKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
    const guard = new McpHttpGuard(make_config(), verifier, storage);
    const reply = make_reply();

    const authInfo = await auth_of(guard, make_request({}), reply);

    expect(authInfo).toBeUndefined();
    expect(reply.statusCode).toBe(401);
  });

  it('writes a 429 and returns undefined once the caller/method is rate-limited', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const storage = make_storage({ isBlocked: true, timeToBlockExpire: 5_000 });
    const guard = new McpHttpGuard(make_config(), verifier, storage);
    const token = await sign(privateKey, 'user-a', 'widgets:read');
    const reply = make_reply();

    const authInfo = await auth_of(
      guard,
      make_request({ authorization: `Bearer ${token}` }),
      reply
    );

    expect(authInfo).toBeUndefined();
    expect(reply.statusCode).toBe(429);
  });

  it('keys the rate limit by the owner key only, never by a client-supplied header such as Mcp-Method [ADR-MCP-0008 A2]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
    const guard = new McpHttpGuard(make_config(), verifier, storage);
    const token = await sign(privateKey, 'user-a', 'widgets:read');

    for (const method of ['tools/call', 'rot-1', 'rot-2']) {
      await guard.handle(
        make_request({
          authorization: `Bearer ${token}`,
          'mcp-method': method,
        }),
        make_reply()
      );
    }

    const keys = (storage.increment as jest.Mock).mock.calls.map(
      (call: unknown[]) => call[0]
    );
    expect(keys).toEqual([
      'owner:user:user-a',
      'owner:user:user-a',
      'owner:user:user-a',
    ]);
  });

  it('counts a failed verification against the socket address and answers 429 once that is exhausted', async () => {
    const { publicKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const counting = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
    const guard = new McpHttpGuard(make_config(), verifier, counting);
    const reply = make_reply();

    await guard.handle(
      { headers: {}, ip: '203.0.113.7' } as unknown as FastifyRequest,
      reply
    );

    expect(counting.increment).toHaveBeenCalledWith(
      'ip:203.0.113.7',
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      'mcp'
    );
    expect(reply.statusCode).toBe(401);

    const blocked = make_storage({ isBlocked: true, timeToBlockExpire: 5_000 });
    const blocked_reply = make_reply();
    await new McpHttpGuard(make_config(), verifier, blocked).handle(
      make_request({}),
      blocked_reply
    );
    expect(blocked_reply.statusCode).toBe(429);
  });

  describe('tenant gate [MCP-NFR-SEC-0019]', () => {
    const TENANT_CONFIG = { authTenantClaim: 'org_id' };

    it('passes a token with a valid tenant and exposes it on the caller', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const config = make_config(TENANT_CONFIG);
      const verifier = new TestVerifier(config, publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(config, verifier, storage);
      const token = await sign(privateKey, 'user-a', 'widgets:read', {
        org_id: 'org-1',
      });
      const reply = make_reply();

      const authInfo = await auth_of(
        guard,
        make_request({ authorization: `Bearer ${token}` }),
        reply
      );

      expect((authInfo as AuthInfoWithActor).caller.tenant).toBe('org-1');
      expect(reply.statusCode).toBeUndefined();
    });

    it.each([
      ['missing', {}],
      ['an array', { org_id: ['victim-org'] }],
      ['a number', { org_id: 42 }],
      ['an object', { org_id: { id: 'victim-org' } }],
      ['a boolean', { org_id: true }],
      ['malformed', { org_id: 'org 1' }],
    ])(
      'answers 403 not_linked with no WWW-Authenticate when the tenant claim is %s',
      async (_label, extra) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const config = make_config(TENANT_CONFIG);
        const verifier = new TestVerifier(config, publicKey);
        const storage = make_storage({
          isBlocked: false,
          timeToBlockExpire: 0,
        });
        const guard = new McpHttpGuard(config, verifier, storage);
        const token = await sign(privateKey, 'user-a', 'widgets:read', extra);
        const reply = make_reply();

        const authInfo = await auth_of(
          guard,
          make_request({ authorization: `Bearer ${token}` }),
          reply
        );

        expect(authInfo).toBeUndefined();
        expect(reply.statusCode).toBe(403);
        expect(JSON.parse(reply.body as string)).toEqual(NOT_LINKED_BODY);
        expect(NOT_LINKED_BODY).toEqual({ error: 'not_linked' });
        expect(reply.sentHeaders['content-type']).toBe('application/json');
        expect(
          Object.keys(reply.sentHeaders).map((h) => h.toLowerCase())
        ).not.toContain('www-authenticate');
        // Counted: the rate limit runs before the tenant gate.
        expect(storage.increment).toHaveBeenCalledTimes(1);
      }
    );

    it('still answers 401, not 403, for an invalid token when the tenant claim is set', async () => {
      const { publicKey } = await generateKeyPair('ES256');
      const config = make_config(TENANT_CONFIG);
      const verifier = new TestVerifier(config, publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(config, verifier, storage);
      const reply = make_reply();

      await guard.handle(make_request({ authorization: 'Bearer nope' }), reply);

      expect(reply.statusCode).toBe(401);
    });

    it('does not gate on a tenant when AUTH_TENANT_CLAIM is unset (single-tenant, unchanged)', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(make_config(), verifier, storage);
      const token = await sign(privateKey, 'user-a', 'widgets:read');
      const reply = make_reply();

      const authInfo = await auth_of(
        guard,
        make_request({ authorization: `Bearer ${token}` }),
        reply
      );

      expect(authInfo?.clientId).toBe('user-a');
      expect(reply.statusCode).toBeUndefined();
    });
  });

  describe('endpoint-wide required scopes [MCP-NFR-SEC-0018]', () => {
    it('lets <domain>:write satisfy a required <domain>:read', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const config = make_config({ authRequiredScopes: ['widgets:read'] });
      const verifier = new TestVerifier(config, publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(config, verifier, storage);
      const token = await sign(privateKey, 'user-a', 'widgets:write');
      const reply = make_reply();

      const authInfo = await auth_of(
        guard,
        make_request({ authorization: `Bearer ${token}` }),
        reply
      );

      expect(authInfo?.scopes).toContain('widgets:read');
      expect(reply.statusCode).toBeUndefined();
    });

    it('answers 403 insufficient_scope when only another domain holds write', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const config = make_config({ authRequiredScopes: ['widgets:read'] });
      const verifier = new TestVerifier(config, publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(config, verifier, storage);
      const token = await sign(privateKey, 'user-a', 'other:write');
      const reply = make_reply();

      await guard.handle(
        make_request({ authorization: `Bearer ${token}` }),
        reply
      );

      expect(reply.statusCode).toBe(403);
      expect(reply.sentHeaders['www-authenticate']).toMatch(
        /insufficient_scope/
      );
    });
  });

  describe('resource_metadata URL with a non-default port [MCP-FR-0006]', () => {
    const PORTED_RESOURCE = 'https://mcp.example.com:8443/mcp';

    it('points the 401 challenge at the metadata document on the same origin and port', async () => {
      const { publicKey } = await generateKeyPair('ES256');
      const config = make_config({ mcpResourceUrl: PORTED_RESOURCE });
      const verifier = new TestVerifier(config, publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(config, verifier, storage);
      const reply = make_reply();

      await guard.handle(make_request({}), reply);

      expect(reply.statusCode).toBe(401);
      expect(reply.sentHeaders['www-authenticate']).toContain(
        'resource_metadata="https://mcp.example.com:8443/.well-known/oauth-protected-resource/mcp"'
      );
    });

    it('stamps the same URL on the verified AuthInfo, which the SDK uses for tool scope challenges', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const config = make_config({ mcpResourceUrl: PORTED_RESOURCE });
      const verifier = new TestVerifier(config, publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(config, verifier, storage);
      const token = await sign(
        privateKey,
        'user-a',
        'widgets:read',
        {},
        PORTED_RESOURCE
      );

      const authInfo = await auth_of(
        guard,
        make_request({ authorization: `Bearer ${token}` }),
        make_reply()
      );

      expect(authInfo?.resourceMetadataUrl?.toString()).toBe(
        'https://mcp.example.com:8443/.well-known/oauth-protected-resource/mcp'
      );
      expect(authInfo?.resource?.toString()).toBe(PORTED_RESOURCE);
    });
  });

  it('keys the rate limit by owner key, so sub=alice and client_id=alice never share a bucket [MCP-FR-0011]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
    const guard = new McpHttpGuard(make_config(), verifier, storage);
    const now = Math.floor(Date.now() / 1000);
    const machine = await new SignJWT({ scope: '', client_id: 'alice' })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey);
    const user = await sign(privateKey, 'alice');

    for (const token of [user, machine]) {
      await guard.handle(
        make_request({
          authorization: `Bearer ${token}`,
          'mcp-method': 'tools/call',
        }),
        make_reply()
      );
    }

    const keys = (storage.increment as jest.Mock).mock.calls.map(
      (call: unknown[]) => call[0]
    );
    expect(keys).toEqual(['owner:user:alice', 'owner:client:alice']);
  });

  it('keys a machine token with sub=client_id=alice apart from a human sub=alice [MCP-FR-0011]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
    const guard = new McpHttpGuard(make_config(), verifier, storage);
    const human = await sign(privateKey, 'alice');
    const machine = await sign(privateKey, 'alice', '', { client_id: 'alice' });

    for (const token of [human, machine]) {
      await guard.handle(
        make_request({
          authorization: `Bearer ${token}`,
          'mcp-method': 'tools/call',
        }),
        make_reply()
      );
    }

    const keys = (storage.increment as jest.Mock).mock.calls.map(
      (call: unknown[]) => call[0]
    );
    expect(keys).toEqual(['owner:user:alice', 'owner:client:alice']);
  });

  describe('dispatch scope check [MCP-NFR-SEC-0018]', () => {
    function request_with(
      token: string,
      body: unknown,
      extra: Record<string, string> = {}
    ): FastifyRequest {
      return {
        headers: { authorization: `Bearer ${token}`, ...extra },
        body,
      } as unknown as FastifyRequest;
    }

    it('refuses a tools/call the token lacks the scope for, with the insufficient_scope challenge, and counts it against the rate limit', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(make_config(), verifier, storage);
      const token = await sign(privateKey, 'user-a', 'upstream:read');
      const reply = make_reply();

      const authInfo = await auth_of(
        guard,
        request_with(token, {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'widgets.get' },
        }),
        reply
      );

      expect(authInfo).toBeUndefined();
      expect(reply.statusCode).toBe(403);
      expect(reply.sentHeaders['www-authenticate']).toMatch(
        /insufficient_scope/
      );
      expect(reply.sentHeaders['www-authenticate']).toMatch(
        /scope="widgets:read"/
      );
      expect(storage.increment).toHaveBeenCalledTimes(1);
    });

    it('lets a tools/call through when the token holds the tool scope', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const storage = make_storage({ isBlocked: false, timeToBlockExpire: 0 });
      const guard = new McpHttpGuard(make_config(), verifier, storage);
      const token = await sign(privateKey, 'user-a', 'widgets:read');
      const reply = make_reply();

      const authInfo = await auth_of(
        guard,
        request_with(
          token,
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'widgets.get' },
          },
          { 'mcp-name': 'widgets.get' }
        ),
        reply
      );

      expect(authInfo?.clientId).toBe('user-a');
      expect(reply.statusCode).toBeUndefined();
    });
  });
});
