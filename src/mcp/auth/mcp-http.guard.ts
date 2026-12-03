import { Inject, Injectable, Logger } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  bearerAuthChallengeResponse,
  OAuthError,
  OAuthErrorCode,
  getOAuthProtectedResourceMetadataUrl,
  verifyBearerToken,
  type AuthInfo,
  type BearerAuthOptions,
} from '@modelcontextprotocol/server';

import { ConfigService } from '@/config/config.service';

import { decide_dispatch } from './dispatch-scope';
import {
  JwksTokenVerifier,
  type AuthInfoWithActor,
} from './jwks-token.verifier';

// Rate limit for /mcp (ADR-MCP-0008 A2). Keyed only by values the server
// derives: the verified caller's owner key, or the socket address for a
// request whose token did not verify. Never a client-supplied header, so a
// caller cannot mint fresh buckets by changing Mcp-Method.
export const MCP_RATE_LIMIT_TTL_MS = 60 * 1000;
export const MCP_RATE_LIMIT_MAX = 60;
const MCP_THROTTLER_NAME = 'mcp';

/** ADR-MCP-0010 A1 MCP-NFR-SEC-0019: the exact 403 body for a caller with no
 * valid tenant. No WWW-Authenticate challenge, because more scopes would
 * not help. */
export const NOT_LINKED_BODY = { error: 'not_linked' } as const;

/** Where the guard sends a request it lets through: the application server,
 * or the unlisted server (unlisted-server.ts) for a request whose target has
 * no scope entry. */
export interface GuardResult {
  authInfo: AuthInfo;
  target: 'application' | 'unlisted';
}

/**
 * The combined POST /mcp gate (ADR-MCP-0001 § Auth, § Protocol), in this
 * order: Bearer token verification (audience-bound JWKS check), rate
 * limiting (every verified request counts, refused or not, and every failed
 * verification counts against its source address), the tenant gate when
 * AUTH_TENANT_CLAIM is set (ADR-MCP-0010 A1), then the dispatch scope check
 * (dispatch-scope.ts). Runs on the /mcp route only (there is no Fastify
 * auth adapter in the SDK — MCP Rules § Auth); see mcp.module.ts.
 *
 * Returns the verified {@link AuthInfo} and the server to send the request
 * to. On any rejection it writes the HTTP response itself and returns
 * `undefined`; the caller MUST treat `undefined` as "response already sent".
 */
@Injectable()
export class McpHttpGuard {
  private readonly logger = new Logger(McpHttpGuard.name);

  constructor(
    private readonly config: ConfigService,
    private readonly verifier: JwksTokenVerifier,
    @Inject(ThrottlerStorage)
    private readonly throttlerStorage: ThrottlerStorage
  ) {}

  async handle(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<GuardResult | undefined> {
    const bearerOptions: BearerAuthOptions = {
      verifier: this.verifier,
      requiredScopes: this.config.config.authRequiredScopes,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(
        new URL(this.config.config.mcpResourceUrl)
      ),
    };

    let authInfo: AuthInfo;
    try {
      authInfo = await verifyBearerToken(
        request.headers.authorization,
        bearerOptions
      );
    } catch (err) {
      if (await this.rate_limited(`ip:${String(request.ip)}`, reply)) {
        return undefined;
      }
      await send_web_response(
        reply,
        bearerAuthChallengeResponse(err, bearerOptions)
      );
      return undefined;
    }

    // The verifier is ours, so the AuthInfo it returned always carries the
    // caller. Counted before the tenant gate and the dispatch check, so a
    // refused request uses up the caller's budget like any other.
    const caller = (authInfo as AuthInfoWithActor).caller;
    if (await this.rate_limited(`owner:${caller.owner_key}`, reply)) {
      return undefined;
    }

    // ADR-MCP-0009 A1: the tenant gate runs after every token check has
    // passed, and before any handler.
    if (
      this.config.config.authTenantClaim !== undefined &&
      caller.tenant === undefined
    ) {
      this.logger.warn(
        `mcp tenant gate refused a caller with no valid tenant claim clientId=${authInfo.clientId}`
      );
      void reply
        .status(403)
        .headers({ 'content-type': 'application/json' })
        .send(JSON.stringify(NOT_LINKED_BODY));
      return undefined;
    }

    // ADR-MCP-0010 A1 MCP-NFR-SEC-0018: the default-deny scope check at
    // dispatch, before the SDK runs any handler (dispatch-scope.ts).
    const decision = decide_dispatch(request.body, authInfo.scopes);
    if (decision.kind === 'insufficient') {
      this.logger.warn(
        `mcp dispatch refused: token lacks the entry's scopes clientId=${authInfo.clientId} required=${decision.required.join(' ')}`
      );
      await send_web_response(
        reply,
        bearerAuthChallengeResponse(
          new OAuthError(
            OAuthErrorCode.InsufficientScope,
            'Insufficient scope'
          ),
          { ...bearerOptions, requiredScopes: decision.required }
        )
      );
      return undefined;
    }

    return {
      authInfo,
      target: decision.kind === 'unlisted' ? 'unlisted' : 'application',
    };
  }

  /** Count one request against `key`; answer 429 and return true when the
   * bucket is exhausted. */
  private async rate_limited(
    key: string,
    reply: FastifyReply
  ): Promise<boolean> {
    const record = await this.throttlerStorage.increment(
      key,
      MCP_RATE_LIMIT_TTL_MS,
      MCP_RATE_LIMIT_MAX,
      MCP_RATE_LIMIT_TTL_MS,
      MCP_THROTTLER_NAME
    );
    if (!record.isBlocked) return false;
    this.logger.warn(`mcp rate limit exceeded key=${key}`);
    void reply
      .status(429)
      .headers({
        'retry-after': Math.ceil(record.timeToBlockExpire / 1000).toString(),
      })
      .send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Too many requests' },
      });
    return true;
  }
}

/** Translate the SDK's web-standard `Response` (built by
 * `bearerAuthChallengeResponse`) into a Fastify reply. */
async function send_web_response(
  reply: FastifyReply,
  response: Response
): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, headerName) => {
    headers[headerName] = value;
  });
  const body = await response.text();
  void reply.status(response.status).headers(headers).send(body);
}
