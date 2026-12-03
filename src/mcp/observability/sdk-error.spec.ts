import {
  MissingRequiredClientCapabilityError,
  UnsupportedProtocolVersionError,
} from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';

import { run_with_trace_context } from '@/common/observability/trace-context';

import { AppFaultError, HandledSdkError } from './app-fault';
import {
  client_rejection_reason,
  codec_rejection_reason,
  handle_sdk_error,
  log_request_state_rejection,
} from './sdk-error';

type MockLogger = PinoLogger & { warn: jest.Mock; error: jest.Mock };

function make_logger(): MockLogger {
  return { warn: jest.fn(), error: jest.fn() } as unknown as MockLogger;
}

const TRACE = 'a'.repeat(32);

describe('client rejection reason (event and reason only, never the level) [MCP-NFR-OBS-0002]', () => {
  it.each([
    [
      'Rejected inbound request (modern-header-without-claim): Invalid params planted',
      'modern-header-without-claim',
    ],
    ['Rejected inbound request (bad cell!): x', 'rejected_inbound_request'],
    ['Not Acceptable: Client must accept text/event-stream', 'not_acceptable'],
    [
      'Unsupported Media Type: Content-Type must be application/json',
      'unsupported_media_type',
    ],
    ['Invalid Request: Batch must not exceed 100 messages', 'invalid_request'],
    ['Bad Request: Server not initialized', 'bad_request'],
  ])('names "%s" as %s', (message, reason) => {
    expect(client_rejection_reason(new Error(message))).toBe(reason);
  });

  it('names the SDK rejection classes by type', () => {
    expect(
      client_rejection_reason(
        new UnsupportedProtocolVersionError({
          supported: ['2026-07-28'],
          requested: '2099-01-01',
        })
      )
    ).toBe('unsupported_protocol_version');
    expect(
      client_rejection_reason(
        new MissingRequiredClientCapabilityError({
          requiredCapabilities: { sampling: {} },
        })
      )
    ).toBe('missing_client_capability');
  });
});

describe('handle_sdk_error: every SDK report once, at once, at warn [MCP-NFR-OBS-0002, MCP-NFR-OBS-0004]', () => {
  it('logs a named client rejection at warn with the request ids, never at error', () => {
    const logger = make_logger();
    run_with_trace_context(
      TRACE,
      () =>
        handle_sdk_error(
          logger,
          new Error('Invalid Request: Batch must not exceed 100 messages')
        ),
      'req-9'
    );
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      {
        event: 'mcp.client_rejection',
        reason: 'invalid_request',
        trace_id: TRACE,
        request_id: 'req-9',
      },
      'mcp.client_rejection'
    );
  });

  it.each([
    // Round 9 probe: the listen router's subscription limit answers -32603.
    'Subscription limit reached',
    'Received a response for an unknown message ID',
    'Failed to write to the response stream',
    'planted SDK-internal fault',
  ])(
    'logs "%s" once as mcp.sdk_error at warn, the known residual for SDK-internal faults',
    (message) => {
      const logger = make_logger();
      handle_sdk_error(logger, new Error(message));
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { event: 'mcp.sdk_error', reason: 'unrecognised' },
        'mcp.sdk_error'
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(message);
    }
  );

  it('skips an app fault the guard already logged, as the same object or rewrapped', () => {
    const logger = make_logger();
    const fault = new AppFaultError();
    handle_sdk_error(logger, fault);
    handle_sdk_error(
      logger,
      new Error(`Uncaught error in notification handler: ${String(fault)}`)
    );
    const handled = new HandledSdkError('requestState rejected');
    handle_sdk_error(
      logger,
      new Error(
        `requestState verification rejected tools/call: ${handled.message}`
      )
    );
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe('requestState codec rejections [MCP-NFR-OBS-0002]', () => {
  it.each(['malformed', 'mac', 'expired', 'bind'])(
    'recognises the codec reason %s',
    (reason) => {
      expect(codec_rejection_reason(new Error(reason))).toBe(reason);
    }
  );

  it('treats anything else the hook throws as a fault', () => {
    expect(codec_rejection_reason(new TypeError('mac'))).toBeUndefined();
    expect(
      codec_rejection_reason(new Error('revocation store unreachable'))
    ).toBeUndefined();
    expect(codec_rejection_reason('mac')).toBeUndefined();
  });

  it('logs one warn line with the reason and ids, never the state', () => {
    const logger = make_logger();
    run_with_trace_context(
      TRACE,
      () => log_request_state_rejection(logger, 'mac'),
      'req-3'
    );
    expect(logger.warn).toHaveBeenCalledWith(
      {
        event: 'mcp.request_state_rejected',
        reason: 'mac',
        trace_id: TRACE,
        request_id: 'req-3',
      },
      'mcp.request_state_rejected'
    );
  });
});
