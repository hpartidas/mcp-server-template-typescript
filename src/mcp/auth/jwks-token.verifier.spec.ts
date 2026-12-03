import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  UnsecuredJWT,
  type JWTVerifyGetKey,
  type KeyLike,
} from 'jose';
import { createHmac } from 'node:crypto';
import { OAuthError } from '@modelcontextprotocol/server';

import { type ConfigService } from '@/config/config.service';

import { Logger } from '@nestjs/common';

import { is_verified_caller, JwksTokenVerifier } from './jwks-token.verifier';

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
    authRequireAtJwtTyp: boolean;
    authTypExceptionReason: string;
    authTypExceptionIssuer: string;
    authTenantClaim: string;
  }> = {}
): ConfigService {
  return {
    config: {
      authIssuer: ISSUER,
      authJwksUrl: `${ISSUER}/jwks.json`,
      mcpResourceUrl: AUDIENCE,
      authRequireAtJwtTyp: true,
      ...overrides,
    },
  } as unknown as ConfigService;
}

/** Sign a token with full control over the protected header's typ. */
async function sign_with_typ(
  privateKey: KeyLike,
  typ: string | undefined,
  claims: Record<string, unknown> = { sub: 'user-a' }
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader(
      typ === undefined ? { alg: 'ES256' } : { alg: 'ES256', typ }
    )
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(privateKey);
}

function base64url(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

async function sign(
  privateKey: KeyLike,
  claims: Record<string, unknown>,
  opts: {
    iss?: string;
    aud?: string;
    exp?: number;
  } = {}
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(opts.exp ?? now + 3600)
    .sign(privateKey);
}

describe('JwksTokenVerifier', () => {
  it('verifies a valid token and maps sub/scope to AuthInfo', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(privateKey, {
      sub: 'user-a',
      scope: 'widgets:read widgets:write',
    });

    const info = await verifier.verifyAccessToken(token);

    expect(info.clientId).toBe('user-a');
    expect(info.scopes).toEqual(['widgets:read', 'widgets:write']);
    expect(info.token).toBe(token);
    expect(info.resource?.toString()).toBe(AUDIENCE);
  });

  it('falls back to client_id when sub is absent', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(privateKey, { client_id: 'service-a' });

    const info = await verifier.verifyAccessToken(token);

    expect(info.clientId).toBe('service-a');
  });

  it('falls back to azp when sub and client_id are both absent', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(privateKey, { azp: 'authorized-party' });

    const info = await verifier.verifyAccessToken(token);

    expect(info.clientId).toBe('authorized-party');
  });

  describe('subject validation [MCP-FR-0011]', () => {
    it('rejects a token with no sub, client_id or azp with invalid_token', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {});

      await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({
        code: 'invalid_token',
        message: 'invalid or expired token',
      });
    });

    it.each([
      ['empty', ''],
      ['a leading space', ' victim'],
      ['a trailing space', 'victim '],
      ['a leading tab', '\tvictim'],
      ['an inner space', 'vic tim'],
      ['CR/LF header injection', 'victim\r\nX-Caller-Tenant: org-b'],
      ['a NUL byte', 'victim\u0000'],
      ['DEL (0x7F)', 'victim\u007f'],
      ['a Latin-1 character', 'café'],
      ['a non-Latin character', '世界'],
      ['256 characters', 'a'.repeat(256)],
      ['a number', 42],
      ['an array', ['victim']],
    ])('rejects a sub that is %s with invalid_token', async (_label, sub) => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, { sub });

      await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({
        code: 'invalid_token',
      });
    });

    it('rejects an invalid client_id when there is no sub', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, { client_id: ' service-a' });

      await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
        OAuthError
      );
    });

    it('never skips an invalid sub in favour of a valid client_id', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: ' victim',
        client_id: 'service-a',
      });

      await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
        OAuthError
      );
    });

    it.each([
      ['one character', 'a'],
      ['255 characters', 'a'.repeat(255)],
      ['every printable ASCII punctuation class', 'auth0|user:1@x.example/~!'],
    ])('accepts a sub of %s', async (_label, sub) => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, { sub });

      const info = await verifier.verifyAccessToken(token);

      expect(info.caller.subject).toBe(sub);
    });
  });

  describe('caller principal_kind and owner_key [MCP-FR-0011]', () => {
    it('is user with owner_key user:<sub> when sub supplies the subject', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'alice',
        client_id: 'some-client',
      });

      const { caller } = await verifier.verifyAccessToken(token);

      expect(caller.principal_kind).toBe('user');
      expect(caller.owner_key).toBe('user:alice');
    });

    it.each([
      ['client_id', { client_id: 'alice' }],
      ['azp', { azp: 'alice' }],
    ])(
      'is client with owner_key client:<id> when %s supplies the subject',
      async (_label, claims) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(make_config(), publicKey);
        const token = await sign(privateKey, claims);

        const { caller } = await verifier.verifyAccessToken(token);

        expect(caller.principal_kind).toBe('client');
        expect(caller.owner_key).toBe('client:alice');
      }
    );

    it.each([
      ['sub only', { sub: 'alice' }, 'user', 'user'],
      [
        'sub and a different client_id',
        { sub: 'alice', client_id: 'app' },
        'user',
        'user',
      ],
      [
        'sub equal to client_id',
        { sub: 'alice', client_id: 'alice' },
        'machine',
        'client',
      ],
      [
        'sub equal to azp, no client_id',
        { sub: 'alice', azp: 'alice' },
        'machine',
        'client',
      ],
      [
        'sub equal to azp while client_id differs',
        { sub: 'alice', client_id: 'bob', azp: 'alice' },
        'machine',
        'client',
      ],
      [
        'sub equal to client_id while azp differs',
        { sub: 'alice', client_id: 'alice', azp: 'bob' },
        'machine',
        'client',
      ],
      [
        'sub differing from both client_id and azp',
        { sub: 'alice', client_id: 'bob', azp: 'carol' },
        'user',
        'user',
      ],
      ['client_id only', { client_id: 'alice' }, 'machine', 'client'],
      ['azp only', { azp: 'alice' }, 'machine', 'client'],
    ])(
      'derives principal_kind from the ADR-MCP-0011 actor_type rule: %s',
      async (_label, claims, actorType, kind) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(make_config(), publicKey);

        const info = await verifier.verifyAccessToken(
          await sign(privateKey, claims)
        );

        expect(info.actorType).toBe(actorType);
        expect(info.caller.principal_kind).toBe(kind);
        expect(info.caller.owner_key).toBe(`${kind}:alice`);
      }
    );

    it('gives a machine token with sub=client_id=alice a different owner key from a human sub=alice', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);

      const human = await verifier.verifyAccessToken(
        await sign(privateKey, { sub: 'alice' })
      );
      const machine = await verifier.verifyAccessToken(
        await sign(privateKey, { sub: 'alice', client_id: 'alice' })
      );

      expect(human.caller.owner_key).toBe('user:alice');
      expect(machine.caller.owner_key).toBe('client:alice');
    });

    it('gives sub=alice and client_id=alice different owner keys', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);

      const user = await verifier.verifyAccessToken(
        await sign(privateKey, { sub: 'alice' })
      );
      const client = await verifier.verifyAccessToken(
        await sign(privateKey, { client_id: 'alice' })
      );

      expect(user.caller.subject).toBe(client.caller.subject);
      expect(user.caller.owner_key).not.toBe(client.caller.owner_key);
    });
  });

  describe('actorType [ADR-MCP-0011]', () => {
    it('is machine when sub is absent and only client_id is present', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, { client_id: 'service-a' });

      const info = await verifier.verifyAccessToken(token);

      expect(info.actorType).toBe('machine');
    });

    it('is machine when sub is absent and only azp is present (no client_id)', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, { azp: 'authorized-party' });

      const info = await verifier.verifyAccessToken(token);

      expect(info.actorType).toBe('machine');
    });

    it('is user when sub is present with no client_id or azp claim', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, { sub: 'user-a' });

      const info = await verifier.verifyAccessToken(token);

      expect(info.actorType).toBe('user');
    });

    it('is machine when sub equals client_id (a machine token whose issuer mints sub = client_id)', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'service-a',
        client_id: 'service-a',
      });

      const info = await verifier.verifyAccessToken(token);

      expect(info.actorType).toBe('machine');
    });

    it('is user when sub differs from client_id (a real delegated user token that also carries a client_id claim)', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'user-a',
        client_id: 'some-oauth-client',
      });

      const info = await verifier.verifyAccessToken(token);

      expect(info.actorType).toBe('user');
    });

    it('is machine when sub equals azp and client_id is absent', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'service-a',
        azp: 'service-a',
      });

      const info = await verifier.verifyAccessToken(token);

      expect(info.actorType).toBe('machine');
    });

    it('is user when sub differs from azp and client_id is absent', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'user-a',
        azp: 'some-authorized-party',
      });

      const info = await verifier.verifyAccessToken(token);

      expect(info.actorType).toBe('user');
    });
  });

  it('reads scopes from an scp array when scope string is absent', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(privateKey, {
      sub: 'user-a',
      scp: ['a:read', 'b:read'],
    });

    const info = await verifier.verifyAccessToken(token);

    expect(info.scopes).toEqual(['a:read', 'b:read']);
  });

  it('defaults scopes to an empty array when neither claim is present', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(privateKey, { sub: 'user-a' });

    const info = await verifier.verifyAccessToken(token);

    expect(info.scopes).toEqual([]);
  });

  it('rejects a token signed by a different key [MCP-NFR-SEC-0005]', async () => {
    const { publicKey } = await generateKeyPair('ES256');
    const { privateKey: otherPrivateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(otherPrivateKey, { sub: 'user-a' });

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('rejects a token from a foreign issuer [MCP-NFR-SEC-0005]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(
      privateKey,
      { sub: 'user-a' },
      { iss: 'https://foreign.example' }
    );

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('rejects a token minted for a different audience [MCP-NFR-SEC-0004]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(
      privateKey,
      { sub: 'user-a' },
      { aud: 'https://other.example/mcp' }
    );

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('rejects a token with no aud claim [MCP-NFR-SEC-0004]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const now = Math.floor(Date.now() / 1000);
    // No .setAudience(...) call at all.
    const token = await new SignJWT({ sub: 'user-a' })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
      .setIssuer(ISSUER)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey);

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('rejects a token whose aud is MCP_RESOURCE_URL plus an extra path segment [MCP-NFR-SEC-0004]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await sign(
      privateKey,
      { sub: 'user-a' },
      { aud: `${AUDIENCE}/extra` }
    );

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('rejects a token whose aud is MCP_RESOURCE_URL without its path [MCP-NFR-SEC-0004]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const origin = new URL(AUDIENCE).origin;
    const token = await sign(privateKey, { sub: 'user-a' }, { aud: origin });

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('rejects an expired token [MCP-NFR-SEC-0005]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const now = Math.floor(Date.now() / 1000);
    // 2 minutes past — well outside the 60s clock-skew allowance.
    const token = await sign(privateKey, { sub: 'user-a' }, { exp: now - 120 });

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('rejects a not-yet-valid token (nbf 2 minutes ahead) [MCP-NFR-SEC-0005]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ sub: 'user-a' })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now)
      .setNotBefore(now + 120)
      .setExpirationTime(now + 3600)
      .sign(privateKey);

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('accepts a token within the 60s clock-skew allowance (positive control) [MCP-NFR-SEC-0005]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const now = Math.floor(Date.now() / 1000);
    // exp 30s in the past and nbf 30s in the future — both inside the 60s
    // tolerance, so this must still verify. Proves the tolerance is real
    // and not just a rejection-only knob (see the two red tests above).
    const token = await new SignJWT({ sub: 'user-a' })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now - 3600)
      .setNotBefore(now + 30)
      .setExpirationTime(now - 30)
      .sign(privateKey);

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: 'user-a',
    });
  });

  it('rejects a token with alg "none" (unsecured JWT) [MCP-NFR-SEC-0005]', async () => {
    const { publicKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const now = Math.floor(Date.now() / 1000);
    const token = new UnsecuredJWT({ sub: 'user-a' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .encode();

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('rejects a token signed HS256 with the JWKS public key bytes as the HMAC secret (algorithm confusion) [MCP-NFR-SEC-0005]', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    void privateKey;
    const now = Math.floor(Date.now() / 1000);

    // The attacker's premise: the server's public key is, by definition,
    // public. If the verifier ever let a caller choose the algorithm, an
    // attacker could sign with HS256 using the public key's raw bytes as
    // the shared secret and forge a token the server would accept.
    const jwk = await exportJWK(publicKey);
    const secret = Buffer.from(JSON.stringify(jwk), 'utf8');
    const header = base64url({ alg: 'HS256', typ: 'at+jwt' });
    const payload = base64url({
      sub: 'attacker',
      iss: ISSUER,
      aud: AUDIENCE,
      iat: now,
      exp: now + 3600,
    });
    const signature = createHmac('sha256', secret)
      .update(`${header}.${payload}`)
      .digest('base64url');
    const token = `${header}.${payload}.${signature}`;

    await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
      OAuthError
    );
  });

  it('omits expiresAt when the token carries no exp claim', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const verifier = new TestVerifier(make_config(), publicKey);
    const token = await new SignJWT({ sub: 'user-a' })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .sign(privateKey);

    const info = await verifier.verifyAccessToken(token);

    expect(info.expiresAt).toBeUndefined();
  });

  describe('access token typ [MCP-NFR-SEC-0016]', () => {
    it.each(['at+jwt', 'application/at+jwt', 'AT+JWT', 'Application/At+Jwt'])(
      'accepts typ %s (case-insensitive, application/ prefix optional)',
      async (typ) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(make_config(), publicKey);
        const token = await sign_with_typ(privateKey, typ);

        await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
          clientId: 'user-a',
        });
      }
    );

    it.each(['JWT', 'jwt', 'at+jwt2', 'application/jwt', 'id+jwt'])(
      'rejects typ %s with the uniform invalid_token error',
      async (typ) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(make_config(), publicKey);
        const token = await sign_with_typ(privateKey, typ);

        await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
          OAuthError
        );
      }
    );

    it('rejects a token with no typ header', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign_with_typ(privateKey, undefined);

      await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
        OAuthError
      );
    });

    describe('with a recorded exception', () => {
      const EXCEPTION = {
        authRequireAtJwtTyp: false,
        authTypExceptionReason: 'issuer does not set typ on access tokens',
        authTypExceptionIssuer: ISSUER,
      };

      it('accepts a token with no typ header', async () => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(make_config(EXCEPTION), publicKey);
        const token = await sign_with_typ(privateKey, undefined);

        await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
          clientId: 'user-a',
        });
      });

      it('still applies the other checks (a foreign issuer is rejected)', async () => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(make_config(EXCEPTION), publicKey);
        const token = await sign(
          privateKey,
          { sub: 'user-a' },
          { iss: 'https://foreign.example' }
        );

        await expect(verifier.verifyAccessToken(token)).rejects.toBeInstanceOf(
          OAuthError
        );
      });

      it('logs one warning at startup naming the issuer and the reason', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const { publicKey } = await generateKeyPair('ES256');

        new TestVerifier(make_config(EXCEPTION), publicKey);

        expect(warn).toHaveBeenCalledTimes(1);
        const [message] = warn.mock.calls[0] as [string];
        expect(message).toContain(`issuer=${ISSUER}`);
        expect(message).toContain(
          'reason=issuer does not set typ on access tokens'
        );
      });
    });

    it('logs no warning when the check is on', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const { publicKey } = await generateKeyPair('ES256');

      new TestVerifier(make_config(), publicKey);

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('scope grammar and hierarchy [MCP-NFR-SEC-0018]', () => {
    it('adds <domain>:read for every <domain>:write the token holds', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'user-a',
        scope: 'widgets:write',
      });

      const info = await verifier.verifyAccessToken(token);

      expect(info.scopes).toEqual(['widgets:write', 'widgets:read']);
      expect(info.caller.scopes).toEqual(['widgets:write', 'widgets:read']);
    });

    it.each([
      'widgets:x:write',
      'Widgets:write',
      'widgets:WRITE',
      'widgets:write2',
      '*',
      'admin',
      'openid',
    ])(
      'ignores the malformed scope %s, so it neither grants nor implies anything',
      async (scope) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(make_config(), publicKey);
        const token = await sign(privateKey, { sub: 'user-a', scope });

        const info = await verifier.verifyAccessToken(token);

        expect(info.scopes).toEqual([]);
      }
    );

    it('does not widen write across domains', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'user-a',
        scope: 'other:write',
      });

      const info = await verifier.verifyAccessToken(token);

      expect(info.scopes).toEqual(['other:write', 'other:read']);
      expect(info.scopes).not.toContain('widgets:read');
    });
  });

  describe('verified caller [MCP-FR-0011]', () => {
    it('carries the subject and scopes of the verified token, and no tenant when no tenant claim is configured', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'user-a',
        scope: 'upstream:read',
        org_id: 'org-1',
      });

      const info = await verifier.verifyAccessToken(token);

      expect(is_verified_caller(info.caller)).toBe(true);
      expect(info.caller.subject).toBe('user-a');
      expect(info.caller.scopes).toEqual(['upstream:read']);
      expect(info.caller.tenant).toBeUndefined();
      expect(Object.isFrozen(info.caller)).toBe(true);
    });

    it('is not a VerifiedCaller for values it did not build', () => {
      expect(is_verified_caller({ subject: 'x', scopes: [] })).toBe(false);
      expect(is_verified_caller(undefined)).toBe(false);
      expect(is_verified_caller(null)).toBe(false);
      expect(is_verified_caller('user:alice')).toBe(false);
    });
  });

  describe('tenant claim [MCP-NFR-SEC-0019]', () => {
    const TENANT_CONFIG = { authTenantClaim: 'org_id' };

    it.each(['org-1', 'ORG_2', 'a', 'x'.repeat(64)])(
      'puts the valid string tenant %s on the caller',
      async (tenant) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(
          make_config(TENANT_CONFIG),
          publicKey
        );
        const token = await sign(privateKey, { sub: 'user-a', org_id: tenant });

        const info = await verifier.verifyAccessToken(token);

        expect(info.caller.tenant).toBe(tenant);
      }
    );

    it.each([
      ['an array', ['victim-org']],
      ['a number', 42],
      ['an object', { id: 'victim-org' }],
      ['a boolean', true],
      ['an empty string', ''],
      ['a string over 64 characters', 'x'.repeat(65)],
      ['a string with a dot', 'org.1'],
      ['a string with a trailing newline', 'org-1\n'],
    ])(
      'leaves the tenant unset for %s, never converting it',
      async (_label, value) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(
          make_config(TENANT_CONFIG),
          publicKey
        );
        const token = await sign(privateKey, { sub: 'user-a', org_id: value });

        const info = await verifier.verifyAccessToken(token);

        expect(info.caller.tenant).toBeUndefined();
      }
    );

    it('leaves the tenant unset when the claim is missing', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(TENANT_CONFIG), publicKey);
      const token = await sign(privateKey, { sub: 'user-a' });

      const info = await verifier.verifyAccessToken(token);

      expect(info.caller.tenant).toBeUndefined();
    });
  });

  it('builds a real remote keyset from config when not overridden', () => {
    // Exercises the production create_key_set path (no network call happens
    // at construction — jose's remote keyset is lazily fetched on first use).
    expect(() => new JwksTokenVerifier(make_config())).not.toThrow();
  });

  describe('scope takes precedence over scp', () => {
    it.each([
      ['an empty scope', ''],
      ['a scope of spaces', '   '],
      ['a non-string scope', 42],
    ])(
      'grants nothing from scp when the token has %s',
      async (_label, scope) => {
        const { publicKey, privateKey } = await generateKeyPair('ES256');
        const verifier = new TestVerifier(make_config(), publicKey);
        const token = await sign(privateKey, {
          sub: 'alice',
          scope,
          scp: ['admin:write'],
        });

        const info = await verifier.verifyAccessToken(token);

        expect(info.scopes).toEqual([]);
        expect(info.caller.scopes).toEqual([]);
      }
    );

    it('uses scope and ignores scp when both are set', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'alice',
        scope: 'widgets:read',
        scp: ['admin:write'],
      });

      const info = await verifier.verifyAccessToken(token);

      expect(info.scopes).toEqual(['widgets:read']);
    });
  });

  describe('claims are read as own properties only', () => {
    it('treats present but non-string scope and client_id claims as absent', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, {
        sub: 'alice',
        scope: ['widgets:read'],
        client_id: 123,
      });

      const info = await verifier.verifyAccessToken(token);

      expect(info.scopes).toEqual([]);
      expect(info.caller.principal_kind).toBe('user');
    });

    it('ignores a polluted Object.prototype for scope, client_id and azp', async () => {
      const { publicKey, privateKey } = await generateKeyPair('ES256');
      const verifier = new TestVerifier(make_config(), publicKey);
      const token = await sign(privateKey, { sub: 'alice' });
      const proto = Object.prototype as unknown as Record<string, unknown>;
      proto['scope'] = 'widgets:write admin:write';
      proto['client_id'] = 'alice';
      proto['azp'] = 'alice';
      let info: Awaited<ReturnType<JwksTokenVerifier['verifyAccessToken']>>;
      try {
        info = await verifier.verifyAccessToken(token);
      } finally {
        delete proto['scope'];
        delete proto['client_id'];
        delete proto['azp'];
      }

      expect(info.scopes).toEqual([]);
      expect(info.actorType).toBe('user');
      expect(info.caller.owner_key).toBe('user:alice');
    });
  });
});
