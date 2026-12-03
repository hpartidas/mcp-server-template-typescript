import { Injectable } from '@nestjs/common';
import {
  createRequestStateCodec,
  type RequestStateCodec,
  type ServerContext,
} from '@modelcontextprotocol/server';

import { ConfigService } from '@/config/config.service';
import { read_verified_caller } from '@/mcp/auth/verified-caller';

/** Payload minted for the `widgets.delete` MRTR confirmation round — see
 * src/mcp/tools/widgets/widgets-delete.tool.ts. Carries the widget id so a
 * retry cannot swap the confirmed target by editing the tool arguments
 * alone (ADR-MCP-0001 MCP-NFR-SEC-0003). */
export interface WidgetDeleteRequestState {
  widgetId: string;
}

const TTL_SECONDS = 300; // 5 minutes — long enough for a human to confirm

/**
 * The MRTR `requestState` HMAC codec (ADR-MCP-0001 MCP-NFR-SEC-0003), keyed from
 * `MCP_REQUEST_STATE_KEY` (>= 32 bytes, enforced by config validation).
 * `bind` ties every minted state to the originating method AND the
 * verified caller's owner key (`<principal_kind>:<subject>`, ADR-MCP-0010 A1) — a captured state replayed by a
 * different caller, or against a different tool, fails verification before
 * any handler runs.
 */
@Injectable()
export class RequestStateProvider {
  readonly codec: RequestStateCodec<WidgetDeleteRequestState>;

  constructor(config: ConfigService) {
    this.codec = createRequestStateCodec<WidgetDeleteRequestState>({
      key: config.config.mcpRequestStateKey,
      ttlSeconds: TTL_SECONDS,
      bind: bind_to_caller_and_method,
    });
  }
}

function bind_to_caller_and_method(ctx: ServerContext): string {
  return `${ctx.mcpReq.method}\0${read_verified_caller(ctx.http?.authInfo)?.owner_key ?? ''}`;
}
