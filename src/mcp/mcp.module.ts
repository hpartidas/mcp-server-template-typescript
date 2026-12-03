import {
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  createMcpHandler,
  type AuthInfo,
  type McpHttpHandler,
  type McpRequestContext,
} from '@modelcontextprotocol/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
// Real (non type-only) import — see mcp-server.factory.ts's comment: NestJS
// DI needs the actual class reference in emitted metadata to resolve this
// constructor parameter.
import { PinoLogger } from 'nestjs-pino';
import type { IncomingMessage } from 'node:http';

import {
  run_with_trace_context,
  set_principal,
  type PrincipalFields,
} from '@/common/observability/trace-context';
import { ConfigService } from '@/config/config.service';
import { WidgetsModule } from '@/modules/widgets/widgets.module';
import { ExampleDirectoryModule } from '@/upstream/example-directory/example-directory.module';

import type { AuthInfoWithActor } from './auth/jwks-token.verifier';
import { JwksTokenVerifier } from './auth/jwks-token.verifier';
import { McpHttpGuard } from './auth/mcp-http.guard';
import { ProtectedResourceMetadataController } from './auth/protected-resource-metadata.controller';
import { McpServerFactory } from './mcp-server.factory';
import { McpRequestLogger } from './observability/mcp-request-logger';
import { guard_app_callback } from './observability/app-fault';
import { handle_sdk_error } from './observability/sdk-error';
import {
  record_trace_id,
  resolve_request_id,
  resolve_trace_id,
} from './observability/trace-id';
import { build_origin_host_hooks } from './origin-host-hooks';
import { assert_valid_scope_declarations } from './auth/scope-grammar';
import { build_unlisted_server } from './auth/unlisted-server';
import { RequestStateProvider } from './request-state.provider';
import { DECLARED_SCOPES } from './tools/tool-scopes';

/** ADR-MCP-0001 MCP-FR-0001: one endpoint, POST only (GET/DELETE fall through
 * to the SDK's own 405 — see `handle_mcp_request` below). */
const MCP_PATH = '/mcp';

/** `create` ignores its context; startup builds one server to check it. */
const STARTUP_CONTEXT = {} as McpRequestContext;

/**
 * Mounts the MCP endpoint on the NestJS-owned Fastify instance (ADR-MCP-0001):
 * `createMcpHandler` builds a fresh `McpServer` per request from
 * {@link McpServerFactory}; `toNodeHandler` adapts it to Fastify's raw
 * `request.raw`/`reply.raw`. Registered directly on the Fastify instance
 * (`app.all`), not as a Nest controller route — the SDK owns the whole
 * request lifecycle for /mcp (headers, JSON-RPC, MRTR), so Nest's own
 * routing/pipes/filters must not intercept it.
 *
 * Origin/Host validation (MCP-NFR-SEC-0001) is a route-level `onRequest`
 * hook, scoped to /mcp only — never applied to health or the well-known
 * routes. Bearer auth + per-caller rate limiting (MCP Rules § Protocol) run
 * as a combined preHandler ({@link McpHttpGuard}), skipped for non-POST
 * methods so GET/DELETE reach the SDK's own 405 unauthenticated, per
 * MCP-FR-0001's acceptance criteria.
 *
 * {@link McpRequestLogger} is the FIRST `onRequest` hook — ahead of
 * Origin/Host validation — so its `mcp.request` summary line (ADR-MCP-0011
 * MCP-NFR-OBS-0001) is emitted for every outcome, including one an earlier
 * hook rejects before the SDK handler ever runs.
 */
@Module({
  imports: [WidgetsModule, ExampleDirectoryModule],
  controllers: [ProtectedResourceMetadataController],
  providers: [
    McpServerFactory,
    RequestStateProvider,
    JwksTokenVerifier,
    McpHttpGuard,
    McpRequestLogger,
  ],
})
export class McpModule implements OnModuleInit, OnModuleDestroy {
  private handler?: McpHttpHandler;
  private unlisted_handler?: McpHttpHandler;

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly config: ConfigService,
    private readonly serverFactory: McpServerFactory,
    private readonly guard: McpHttpGuard,
    private readonly requestLogger: McpRequestLogger,
    private readonly pinoLogger: PinoLogger
  ) {}

  /** Extracted (rather than inline) so it is independently testable —
   * see mcp.module.spec.ts.
   *
   * Review round 1 fix (2026-09-30, ADR-MCP-0011 MCP-NFR-OBS-0004): this
   * used to log through the plain NestJS `Logger` with the SDK error's own
   * `.message`/`.stack` — no `failure` pino event, no trace_id correlation,
   * for the SDK's own catch-all around `tools/call` dispatch on `/mcp`. It
   * now goes through the SAME shared `log_failure` every other unexpected
   * exception in this template uses: one `failure` line at error, a FIXED
   * safe message, `err`'s own text never logged. When this fires inside a
   * request's async chain, `get_trace_id()`/`get_principal()` (read inside
   * `log_failure`) resolve from the SAME request-scoped context every other
   * line for that request reads; outside a request, they resolve to
   * `undefined` and are simply omitted (see failure-logger.ts), never a
   * crash. */
  private handle_sdk_error = (err: Error): void => {
    handle_sdk_error(this.pinoLogger, err);
  };

  onModuleInit(): void {
    // ADR-MCP-0010 MCP-FR-0008 / A1 MCP-NFR-SEC-0018: every declared scope
    // must match the grammar, and one server is built through the same
    // `create` requests use, which checks every tool and resource it
    // registered. Either failure stops startup before /mcp is mounted.
    assert_valid_scope_declarations(DECLARED_SCOPES, 'DECLARED_SCOPES');
    this.serverFactory.create(STARTUP_CONTEXT);

    const app = this.httpAdapterHost.httpAdapter.getInstance<FastifyInstance>();

    // The factory is app code: what it throws logs one failure at error
    // when thrown, and the caller gets a generic message (app-fault.ts).
    const handler = createMcpHandler(
      guard_app_callback(
        this.serverFactory.create,
        this.pinoLogger,
        'The MCP server factory'
      ),
      {
        legacy: 'stateless',
        maxRequestBodySize: this.config.config.mcpMaxRequestBodyBytes,
        onerror: this.handle_sdk_error,
      }
    );
    this.handler = handler;
    const node = toNodeHandler(handler);
    // ADR-MCP-0010 A1 / ADR-MCP-0001 A2: requests whose target has no scope
    // entry go to a server that holds nothing, so the SDK answers them as
    // unknown and no application handler runs (auth/unlisted-server.ts).
    // Logged like the application server (ADR-MCP-0011 A1): the same error
    // hook on the legacy leg, and the same guard around the factory.
    const unlisted = createMcpHandler(
      guard_app_callback(
        (ctx: McpRequestContext) => {
          const server = build_unlisted_server(ctx);
          server.server.onerror = this.handle_sdk_error;
          return server;
        },
        this.pinoLogger,
        'The unlisted MCP server factory'
      ),
      {
        legacy: 'stateless',
        maxRequestBodySize: this.config.config.mcpMaxRequestBodyBytes,
        onerror: this.handle_sdk_error,
      }
    );
    this.unlisted_handler = unlisted;
    const unlisted_node = toNodeHandler(unlisted);

    app.all(
      MCP_PATH,
      {
        onRequest: [
          // Callback-style (3-arg), not `async (request, reply) => {...}`:
          // Fastify treats a 2-arg hook as promise-returning and awaits
          // it — a plain non-async 2-arg function that returns `undefined`
          // is not a thenable, and the hook chain hangs forever waiting on
          // it. `attach()` itself is synchronous (it only registers
          // listeners), so `done()` fires immediately.
          //
          // ADR-MCP-0011 Amendment A1 (one trace id per request): the trace
          // id is resolved HERE, exactly once, and `done()` — which drives
          // every remaining onRequest hook, the auth guard, and the SDK
          // handler itself — is called from INSIDE
          // `run_with_trace_context`. Node's AsyncLocalStorage carries that
          // same context through the whole async chain this synchronously
          // triggers (hooks, tool handlers, repository and upstream calls),
          // so every log line produced while serving this request reads
          // the SAME trace id back out (trace-context.ts) — never a second,
          // independent resolution.
          (request: FastifyRequest, reply: FastifyReply, done: () => void) => {
            const traceId = resolve_trace_id(request.raw);
            record_trace_id(request.raw, traceId);
            run_with_trace_context(
              traceId,
              () => {
                this.requestLogger.attach(request, reply, traceId);
                done();
              },
              resolve_request_id(request.raw, traceId)
            );
          },
          ...build_origin_host_hooks(this.config.config),
        ],
      },
      (request: FastifyRequest, reply: FastifyReply) =>
        this.handle_mcp_request(request, reply, node, unlisted_node)
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.handler?.close();
    await this.unlisted_handler?.close();
  }

  private async handle_mcp_request(
    request: FastifyRequest,
    reply: FastifyReply,
    node: ReturnType<typeof toNodeHandler>,
    unlisted_node: ReturnType<typeof toNodeHandler>
  ): Promise<void> {
    if (request.method !== 'POST') {
      // No session, no state, nothing to authenticate for a method the SDK
      // itself rejects — let it answer 405 (MCP-FR-0001).
      await node(to_node_request(request.raw), reply.raw, request.body);
      return;
    }

    const result = await this.guard.handle(request, reply);
    if (result === undefined) {
      return; // McpHttpGuard already wrote the response (401/403/429).
    }

    // ADR-MCP-0011 Decision: "Principal fields, set after ADR-MCP-0009
    // verification". Written to the SAME request-scoped context the trace
    // id lives in (trace-context.ts), so every call.start/call.end and
    // failure line produced for the rest of this request — deep inside a
    // tool, a repository or an upstream client, none of which see
    // `authInfo` directly — carries it too.
    const principal = principal_fields_from_auth_info(result.authInfo);
    if (principal !== undefined) set_principal(principal);

    const target = result.target === 'unlisted' ? unlisted_node : node;
    await target(
      to_node_request(request.raw, result.authInfo),
      reply.raw,
      request.body
    );
  }
}

/**
 * Adapt Fastify's raw `IncomingMessage` to the SDK's duck-typed
 * `NodeIncomingMessageLike`. A real `IncomingMessage` satisfies that shape
 * at runtime; the cast exists only because `@types/node`'s `method?: string
 * | undefined` and the target's `exactOptionalPropertyTypes`-checked
 * `method?: string` disagree on optional-property variance, not because of
 * an actual structural mismatch. Setting `auth` here is how `toNodeHandler`
 * forwards the verified caller identity into `ctx.http.authInfo`
 * (fastify.md "Forward auth and the parsed body").
 */
function to_node_request(
  raw: IncomingMessage,
  auth?: AuthInfo
): Parameters<ReturnType<typeof toNodeHandler>>[0] {
  return Object.assign(
    raw,
    auth !== undefined ? { auth } : {}
  ) as unknown as Parameters<ReturnType<typeof toNodeHandler>>[0];
}

/**
 * Pulled out as its own pure function (from `handle_mcp_request`'s body) so
 * every combination is directly unit-testable without driving the whole
 * Fastify/SDK request path. Mirrors McpRequestLogger's own "omit when the
 * empty string" rule (no identity claim on the token) — `undefined` when
 * there is no `clientId` to report, or when `authInfo` is a plain
 * {@link AuthInfo} with no `actorType` at all (the SDK's own type has no
 * such field; only {@link AuthInfoWithActor}, which
 * `JwksTokenVerifier.verifyAccessToken` always returns, does).
 */
export function principal_fields_from_auth_info(
  authInfo: AuthInfo
): PrincipalFields | undefined {
  const actorType = (authInfo as Partial<AuthInfoWithActor>).actorType;
  if (authInfo.clientId === '' || actorType === undefined) return undefined;
  return {
    actor_id: authInfo.clientId,
    auth_id: authInfo.clientId,
    actor_type: actorType,
  };
}
