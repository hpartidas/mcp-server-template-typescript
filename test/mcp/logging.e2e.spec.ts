import pino from 'pino';

import { buildPinoHttpOptions } from '@/app.module';

/**
 * MCP-NFR-SEC-0010 (ADR-MCP-0011): request logs must
 * never carry the caller's credential. Exercises the REAL redact config
 * against a REAL pino instance and inspects the actual serialized output —
 * a value-equality check on the config array (see app.module.spec.ts) would
 * pass even if the redact path string were subtly wrong (e.g. wrong case,
 * wrong nesting) and pino silently redacted nothing.
 */
describe('logging redaction [MCP-NFR-SEC-0010]', () => {
  const serialized: string[] = [];
  function capture_log_line(
    payload: Record<string, unknown>
  ): Record<string, unknown> {
    const chunks: string[] = [];
    const destination = {
      write: (chunk: string): void => {
        chunks.push(chunk);
      },
    };
    const logger = pino(buildPinoHttpOptions('production'), destination);
    logger.info(payload, 'request completed');
    const line = JSON.parse(chunks.join('')) as Record<string, unknown>;
    serialized.push(chunks.join(''));
    return line;
  }

  it('redacts req.headers.authorization — the token never reaches the log line', () => {
    const line = capture_log_line({
      req: {
        headers: {
          authorization: 'Bearer super-secret-token',
          'mcp-method': 'tools/call',
        },
      },
    });

    const req = line['req'] as { headers: Record<string, string> };
    // The header allowlist drops it (log-request-fields.ts); the fixed-path
    // redact stays as a second layer.
    expect(req.headers).not.toHaveProperty('authorization');
    expect(serialized.at(-1)).not.toContain('super-secret-token');
    // Positive control: a non-secret field on the same object is untouched —
    // proves the destination isn't just empty/broken.
    expect(req.headers['mcp-method']).toBe('tools/call');
  });

  it('redacts req.headers.cookie the same way', () => {
    const line = capture_log_line({
      req: { headers: { cookie: 'session=super-secret-session' } },
    });

    const req = line['req'] as { headers: Record<string, string> };
    expect(req.headers).not.toHaveProperty('cookie');
    expect(serialized.at(-1)).not.toContain('super-secret-session');
  });

  // ADR-MCP-0011 MCP-NFR-SEC-0010: a second, independent layer under the
  // fixed-path `redact` option above — catches these key names wherever a
  // future log call happens to place them (a tool argument, a nested
  // object), not only at the two paths pino's own redact knows about.
  it.each([
    'token',
    'access_token',
    'password',
    'secret',
    'requestState',
    'inputResponses',
  ])(
    'redacts a "%s" field at any depth in the logged object, not just req.headers',
    (key) => {
      const MARKER = 'marker-value-should-never-appear-in-output';
      const line = capture_log_line({ deeply: { nested: { [key]: MARKER } } });

      expect(JSON.stringify(line)).not.toContain(MARKER);
      const deeply = line['deeply'] as Record<string, Record<string, string>>;
      expect(deeply.nested?.[key]).toBe('[Redacted]');
    }
  );

  it('base fields (service, environment, release) are present on every line [ADR-MCP-0011]', () => {
    const line = capture_log_line({});

    expect(line['service']).toBe('mcp-server-template-typescript');
    expect(line['environment']).toBe('production');
    expect(line['release']).toBe('0.1.0');
  });
});
