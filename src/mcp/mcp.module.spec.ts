import type { HttpAdapterHost } from '@nestjs/core';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';

import { type ConfigService } from '@/config/config.service';

import type { McpHttpGuard } from './auth/mcp-http.guard';
import { McpModule, principal_fields_from_auth_info } from './mcp.module';
import { McpServerFactory } from './mcp-server.factory';
import {
  ScopeRegistrationError,
  type ScopedRegistrar,
} from './scope-registration';
import { register_widgets_get_tool } from './tools/widgets/widgets-get.tool';
import type { McpRequestLogger } from './observability/mcp-request-logger';

/** A stub factory: `create` returns a placeholder server. onModuleInit
 * calls it once for the startup check; the check itself runs inside the
 * real `create` (see the failing-factory case below and
 * scope-registration.spec.ts). */
function make_server_factory(): McpServerFactory {
  return { create: () => ({}) } as unknown as McpServerFactory;
}

function make_request_logger(): McpRequestLogger {
  return { attach: jest.fn() } as unknown as McpRequestLogger;
}

function make_pino_logger(): { error: jest.Mock; warn: jest.Mock } {
  return { error: jest.fn(), warn: jest.fn() };
}

function make_config(): ConfigService {
  return {
    config: {
      mcpAllowedHosts: ['localhost'],
      mcpAllowedOrigins: ['localhost'],
      mcpMaxRequestBodyBytes: 4_194_304,
    },
  } as unknown as ConfigService;
}

interface RouteCapture {
  path: string;
  opts: { onRequest: unknown[] };
  handler: (request: unknown, reply: unknown) => Promise<void>;
}

function make_adapter_host(): {
  adapterHost: HttpAdapterHost;
  routes: RouteCapture[];
} {
  const routes: RouteCapture[] = [];
  const fastifyStub = {
    all: (
      path: string,
      opts: RouteCapture['opts'],
      handler: RouteCapture['handler']
    ) => {
      routes.push({ path, opts, handler });
    },
  };
  const adapterHost = {
    httpAdapter: { getInstance: () => fastifyStub },
  } as unknown as HttpAdapterHost;
  return { adapterHost, routes };
}

function make_raw_request(method: string): Record<string, unknown> {
  return {
    method,
    url: '/mcp',
    headers: {},
    [Symbol.asyncIterator]: async function* () {
      // no body chunks
    },
  };
}

function make_raw_response(): Record<string, unknown> {
  return {
    writeHead: () => undefined,
    write: () => true,
    end: () => undefined,
    on: () => undefined,
    destroyed: false,
  };
}

function make_reply(): { statusCode?: number; raw: Record<string, unknown> } {
  const reply: Record<string, unknown> & {
    statusCode?: number;
    raw: Record<string, unknown>;
  } = {
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    headers() {
      return reply;
    },
    send() {
      return reply;
    },
    raw: make_raw_response(),
  };
  return reply;
}

describe('McpModule', () => {
  it('fails startup and mounts nothing when the real create builds a server that breaks the scope rule [MCP-FR-0008]', () => {
    const { adapterHost, routes } = make_adapter_host();
    const factory = new McpServerFactory(
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    // Registers only one tool: the other TOOL_SCOPES entries have no
    // registration, so the live-server check inside create throws.
    factory.register_primitives = (registrar: ScopedRegistrar): void => {
      register_widgets_get_tool(registrar, {
        widgetsService: {} as never,
        pinoLogger: {} as never,
      });
    };
    const module = new McpModule(
      adapterHost,
      make_config(),
      factory,
      { handle: jest.fn() } as unknown as McpHttpGuard,
      make_request_logger(),
      make_pino_logger() as unknown as PinoLogger
    );

    expect(() => module.onModuleInit()).toThrow(ScopeRegistrationError);
    expect(routes).toHaveLength(0);
  });

  it('starts with the real factory: create passes the live-server check', () => {
    const { adapterHost, routes } = make_adapter_host();
    const module = new McpModule(
      adapterHost,
      make_config(),
      new McpServerFactory({} as never, {} as never, {} as never, {} as never),
      { handle: jest.fn() } as unknown as McpHttpGuard,
      make_request_logger(),
      make_pino_logger() as unknown as PinoLogger
    );

    module.onModuleInit();
    expect(routes).toHaveLength(1);
  });

  it('fails startup when a declared tool scope is outside the scope grammar [MCP-NFR-SEC-0018]', async () => {
    await jest.isolateModulesAsync(async () => {
      jest.doMock('./tools/tool-scopes', () => ({
        DECLARED_SCOPES: ['widgets:read', 'Widgets:write'],
        TOOL_SCOPES: {},
        RESOURCE_SCOPES: {},
      }));
      const { McpModule: IsolatedModule } = await import('./mcp.module');
      const { ScopeDeclarationError } = await import('./auth/scope-grammar');
      const { adapterHost, routes } = make_adapter_host();
      const module = new IsolatedModule(
        adapterHost,
        make_config(),
        make_server_factory(),
        { handle: jest.fn() } as unknown as McpHttpGuard,
        make_request_logger(),
        make_pino_logger() as unknown as PinoLogger
      );

      expect(() => module.onModuleInit()).toThrow(ScopeDeclarationError);
      // Nothing is mounted: the server never starts serving /mcp.
      expect(routes).toHaveLength(0);
    });
  });

  it('closes the underlying handler on destroy when init already ran', async () => {
    const { adapterHost, routes } = make_adapter_host();
    const serverFactory = make_server_factory();
    const guard = { handle: jest.fn() } as unknown as McpHttpGuard;
    const module = new McpModule(
      adapterHost,
      make_config(),
      serverFactory,
      guard,
      make_request_logger(),
      make_pino_logger() as unknown as PinoLogger
    );

    module.onModuleInit();
    expect(routes).toHaveLength(1);
    expect(routes[0]?.path).toBe('/mcp');

    await expect(module.onModuleDestroy()).resolves.toBeUndefined();
  });

  it('is a no-op on destroy when init never ran', async () => {
    const { adapterHost } = make_adapter_host();
    const serverFactory = make_server_factory();
    const guard = { handle: jest.fn() } as unknown as McpHttpGuard;
    const module = new McpModule(
      adapterHost,
      make_config(),
      serverFactory,
      guard,
      make_request_logger(),
      make_pino_logger() as unknown as PinoLogger
    );

    await expect(module.onModuleDestroy()).resolves.toBeUndefined();
  });

  it('routes a non-POST request straight through without consulting the guard', async () => {
    const { adapterHost, routes } = make_adapter_host();
    const serverFactory = make_server_factory();
    const guard = { handle: jest.fn() } as unknown as McpHttpGuard;
    const module = new McpModule(
      adapterHost,
      make_config(),
      serverFactory,
      guard,
      make_request_logger(),
      make_pino_logger() as unknown as PinoLogger
    );
    module.onModuleInit();

    const request = { method: 'GET', raw: make_raw_request('GET') };
    const reply = make_reply();
    await routes[0]?.handler(request, reply);

    expect(guard.handle).not.toHaveBeenCalled();
  });

  it('consults the guard for a POST request and stops when the guard rejects it', async () => {
    const { adapterHost, routes } = make_adapter_host();
    const serverFactory = make_server_factory();
    const guard = {
      handle: jest.fn().mockResolvedValue(undefined),
    } as unknown as McpHttpGuard;
    const module = new McpModule(
      adapterHost,
      make_config(),
      serverFactory,
      guard,
      make_request_logger(),
      make_pino_logger() as unknown as PinoLogger
    );
    module.onModuleInit();

    const request = {
      method: 'POST',
      raw: make_raw_request('POST'),
      headers: {},
    };
    const reply = make_reply();
    await routes[0]?.handler(request, reply);

    expect(guard.handle).toHaveBeenCalledTimes(1);
  });

  it('proceeds to the SDK handler without setting a principal when the verified caller has no identity to report', async () => {
    const { adapterHost, routes } = make_adapter_host();
    const serverFactory = { create: () => ({}) } as unknown as McpServerFactory;
    const guard = {
      // clientId '' — principal_fields_from_auth_info returns undefined
      // (mcp.module.ts's own "no identity to report" branch).
      handle: jest.fn().mockResolvedValue({
        authInfo: {
          token: 't',
          clientId: '',
          scopes: [],
          resource: new URL('http://localhost:3000/mcp'),
        },
        target: 'application',
      }),
    } as unknown as McpHttpGuard;
    const module = new McpModule(
      adapterHost,
      make_config(),
      serverFactory,
      guard,
      make_request_logger(),
      make_pino_logger() as unknown as PinoLogger
    );
    module.onModuleInit();

    const request = {
      method: 'POST',
      raw: make_raw_request('POST'),
      headers: {},
    };
    const reply = make_reply();

    await expect(routes[0]?.handler(request, reply)).resolves.toBeUndefined();
    expect(guard.handle).toHaveBeenCalledTimes(1);
  });

  it('logs an SDK-reported error once at warn as mcp.sdk_error, never the raw message [MCP-NFR-OBS-0002]', () => {
    const { adapterHost } = make_adapter_host();
    const serverFactory = { create: () => ({}) } as unknown as McpServerFactory;
    const guard = { handle: jest.fn() } as unknown as McpHttpGuard;
    const pinoLogger = make_pino_logger();
    const module = new McpModule(
      adapterHost,
      make_config(),
      serverFactory,
      guard,
      make_request_logger(),
      pinoLogger as unknown as PinoLogger
    );

    const marker = 'planted-marker-sdk-internal-failure';
    const err = new Error(marker);
    module['handle_sdk_error'](err);

    expect(pinoLogger.error).not.toHaveBeenCalled();
    expect(pinoLogger.warn).toHaveBeenCalledTimes(1);
    const [fields, event] = pinoLogger.warn.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(event).toBe('mcp.sdk_error');
    expect(fields).toMatchObject({
      event: 'mcp.sdk_error',
      reason: 'unrecognised',
    });
    expect(JSON.stringify(fields)).not.toContain(marker);
  });
});

describe('principal_fields_from_auth_info [ADR-MCP-0011]', () => {
  const BASE: AuthInfo = {
    token: 't',
    clientId: 'user-a',
    scopes: [],
    resource: new URL('http://localhost:3000/mcp'),
  };

  it('returns the principal fields for a caller with a non-empty clientId and an actorType', () => {
    const authInfo = { ...BASE, actorType: 'user' } as never;

    expect(principal_fields_from_auth_info(authInfo)).toEqual({
      actor_id: 'user-a',
      auth_id: 'user-a',
      actor_type: 'user',
    });
  });

  it('returns undefined when clientId is the empty string (no identity claim on the token)', () => {
    const authInfo = { ...BASE, clientId: '', actorType: 'machine' } as never;

    expect(principal_fields_from_auth_info(authInfo)).toBeUndefined();
  });

  it('returns undefined when actorType is absent (a plain AuthInfo, not AuthInfoWithActor)', () => {
    expect(principal_fields_from_auth_info(BASE)).toBeUndefined();
  });
});
