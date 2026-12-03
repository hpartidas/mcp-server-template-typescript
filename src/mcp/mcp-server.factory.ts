import { Injectable } from '@nestjs/common';
import {
  McpServer,
  type McpRequestContext,
} from '@modelcontextprotocol/server';
// A real (non type-only) import: NestJS DI resolves this constructor
// parameter by its emitted `design:paramtypes` metadata, which an
// `import type` erases entirely (the parameter would resolve to nothing to
// match against, and DI would fail at module compile time).
import { PinoLogger } from 'nestjs-pino';

import { install_tool_error_wrapper } from '@/common/observability/tool-error-wrapper';
import {
  HandledSdkError,
  install_app_callback_guard,
  report_app_fault,
} from '@/mcp/observability/app-fault';
import {
  codec_rejection_reason,
  handle_sdk_error,
  log_request_state_rejection,
} from '@/mcp/observability/sdk-error';
import { WidgetsService } from '@/modules/widgets/widgets.service';
import { ExampleDirectoryClient } from '@/upstream/example-directory/example-directory.client';

import { register_widgets_explain_prompt } from './prompts/widgets-explain.prompt';
import { RequestStateProvider } from './request-state.provider';
import { assert_server_scopes, ScopedRegistrar } from './scope-registration';
import { register_widgets_summary_resource } from './resources/widgets-summary.resource';
import { register_upstream_lookup_tool } from './tools/upstream/upstream-lookup.tool';
import { register_widgets_delete_tool } from './tools/widgets/widgets-delete.tool';
import { register_widgets_get_tool } from './tools/widgets/widgets-get.tool';

export const SERVER_NAME = 'mcp-server-template-typescript';
export const SERVER_VERSION = '0.1.0';
const SERVER_INSTRUCTIONS =
  'Tools: widgets.get (read one of your widgets), widgets.delete (delete one of your widgets, confirmation required), upstream.lookup (query the example directory upstream). Resource widgets://summary reports how many widgets you own. Prompt widgets.explain drafts a one-sentence explanation of a named widget.';

/**
 * Builds one fresh {@link McpServer} per request (ADR-MCP-0001: the server is
 * stateless — `createMcpHandler` calls {@link create} once per exchange, so
 * there is nothing to reset between calls). Tools, the resource and the
 * prompt are registered here in a FIXED order (MCP Rules § Tools:
 * `tools/list` must never be built from an unordered source) — never
 * reorder without a reason, since MCP-FR-0003 asserts a stable order.
 *
 * Dependencies are injected once, as ordinary NestJS singleton providers
 * (WidgetsService, ExampleDirectoryClient, RequestStateProvider) — every
 * `McpServer` instance this factory builds closes over the SAME injected
 * singletons, which is safe because none of them hold per-caller state; all
 * caller-scoping happens per call, from `ctx.http.authInfo`.
 */
@Injectable()
export class McpServerFactory {
  constructor(
    private readonly widgetsService: WidgetsService,
    private readonly directoryClient: ExampleDirectoryClient,
    private readonly requestState: RequestStateProvider,
    private readonly pinoLogger: PinoLogger
  ) {}

  create = (_ctx: McpRequestContext): McpServer => {
    const server = new McpServer(
      { name: SERVER_NAME, version: SERVER_VERSION },
      {
        instructions: SERVER_INSTRUCTIONS,
        requestState: {
          // The hook logs its own outcome, since the SDK rewraps whatever
          // it throws: a codec rejection is one warn line, anything else a
          // failure. The rethrown error is tagged so the SDK's report of
          // it is not logged again (app-fault.ts); the caller only ever
          // gets the SDK's fixed "Invalid or expired requestState".
          verify: async (state, ctx) => {
            try {
              return await this.requestState.codec.verify(state, ctx);
            } catch (err) {
              const reason = codec_rejection_reason(err);
              if (reason !== undefined) {
                log_request_state_rejection(this.pinoLogger, reason);
                throw new HandledSdkError('requestState rejected');
              }
              report_app_fault(
                this.pinoLogger,
                err,
                'The requestState verify hook'
              );
              throw new HandledSdkError('requestState verify hook failed');
            }
          },
        },
      }
    );

    // ADR-MCP-0011 Amendment A1: on the legacy (2025-era) leg the SDK
    // reports its transport's rejections and faults through this server's
    // own error hook, not the handler's. Route both through the same
    // classifier, so a rejection logs one warn line and a fault one failure.
    server.server.onerror = (err: Error): void => {
      handle_sdk_error(this.pinoLogger, err);
    };

    // ADR-MCP-0011 Amendment A1: every handler, ResourceTemplate callback,
    // notification handler and config callback registered from here on is
    // guarded: what it throws logs one failure at error when thrown, and
    // the caller gets a generic message (app-fault.ts). Installed before the
    // registrar registers anything, so every callback the registrar hands
    // the SDK (tool, resource and template callbacks, prompts, and the
    // scope challenges it builds) passes through the guard.
    install_app_callback_guard(server, this.pinoLogger);

    // ADR-MCP-0011 MCP-NFR-OBS-0004: installed BEFORE any tool registers,
    // so every tool (including any a future server adds the same way)
    // gets the safety net — see tool-error-wrapper.ts's doc.
    install_tool_error_wrapper(server, this.pinoLogger);

    const registrar = new ScopedRegistrar(server);
    this.register_primitives(registrar);
    registrar.seal();
    // ADR-MCP-0010 MCP-FR-0008: every server, including the one startup
    // builds, is checked before it serves anything.
    assert_server_scopes(server);

    return server;
  };

  /**
   * Registers every tool, resource and prompt through the registrar, in a
   * fixed order (see class doc). Only `create` calls it, through
   * `this.register_primitives(...)` — never detached, so (unlike `create`
   * itself) this can be a plain method rather than an arrow field, which is
   * what lets a subclass call `super.register_primitives(registrar)` to
   * register the real production primitives alongside its own (a test
   * harness's test-only fixtures or a test-only probe).
   */
  register_primitives(registrar: ScopedRegistrar): void {
    register_widgets_get_tool(registrar, {
      widgetsService: this.widgetsService,
      pinoLogger: this.pinoLogger,
    });
    register_widgets_delete_tool(registrar, {
      widgetsService: this.widgetsService,
      requestState: this.requestState,
      pinoLogger: this.pinoLogger,
    });
    register_upstream_lookup_tool(registrar, {
      directoryClient: this.directoryClient,
      pinoLogger: this.pinoLogger,
    });
    register_widgets_summary_resource(registrar, {
      widgetsService: this.widgetsService,
    });
    register_widgets_explain_prompt(registrar);
  }
}
