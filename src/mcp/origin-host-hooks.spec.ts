import type { FastifyReply, FastifyRequest } from 'fastify';

import type { Config } from '@/config/config.schema';

import { build_origin_host_hooks } from './origin-host-hooks';

function make_config(overrides: Partial<Config> = {}): Config {
  return {
    mcpAllowedHosts: ['localhost'],
    mcpAllowedOrigins: ['localhost'],
    ...overrides,
  } as Config;
}

interface ReplyStub {
  statusCode: number;
  code(code: number): ReplyStub;
  header(): ReplyStub;
  type(): ReplyStub;
  send(body?: unknown): ReplyStub;
}

function make_reply(): ReplyStub {
  const reply: ReplyStub = {
    statusCode: 0,
    code(code: number) {
      reply.statusCode = code;
      return reply;
    },
    header() {
      return reply;
    },
    type() {
      return reply;
    },
    send() {
      return reply;
    },
  };
  return reply;
}

function make_request(headers: Record<string, string>): FastifyRequest {
  return { headers } as unknown as FastifyRequest;
}

describe('build_origin_host_hooks (MCP-NFR-SEC-0001)', () => {
  it('returns exactly two hooks: Host then Origin validation', () => {
    const hooks = build_origin_host_hooks(make_config());
    expect(hooks).toHaveLength(2);
  });

  it('the Host hook rejects a disallowed Host', async () => {
    const hooks = build_origin_host_hooks(make_config());
    const reply = make_reply();

    await hooks[0]!(
      make_request({ host: 'rebound.example' }),
      reply as unknown as FastifyReply
    );

    expect(reply.statusCode).toBe(403);
  });

  it('the Host hook passes an allowed Host through', async () => {
    const hooks = build_origin_host_hooks(make_config());
    const reply = make_reply();

    await hooks[0]!(
      make_request({ host: 'localhost' }),
      reply as unknown as FastifyReply
    );

    expect(reply.statusCode).toBe(0);
  });

  it('the Origin hook rejects a disallowed Origin', async () => {
    const hooks = build_origin_host_hooks(make_config());
    const reply = make_reply();

    await hooks[1]!(
      make_request({ host: 'localhost', origin: 'https://evil.example' }),
      reply as unknown as FastifyReply
    );

    expect(reply.statusCode).toBe(403);
  });

  it('the Origin hook passes a request with no Origin header (non-browser clients)', async () => {
    const hooks = build_origin_host_hooks(make_config());
    const reply = make_reply();

    await hooks[1]!(
      make_request({ host: 'localhost' }),
      reply as unknown as FastifyReply
    );

    expect(reply.statusCode).toBe(0);
  });
});
