import type { FastifyInstance, InjectOptions } from 'fastify';

type InjectMethod = NonNullable<InjectOptions['method']>;

/**
 * A `fetch`-shaped function that serves every request through Fastify's
 * `.inject()` — in-process, no socket, and (unlike routing through
 * `new Request()`) never strips a "forbidden" header such as `Host`, which
 * the fetch spec would otherwise silently drop. This is what lets the
 * Origin/Host rejection tests set an arbitrary `Host` header through the
 * same transport the MCP `Client` uses.
 *
 * Passed as `StreamableHTTPClientTransport`'s `fetch` option — the real SDK
 * `Client` drives every request through the real `createMcpHandler` and the
 * app's own Fastify hooks/guards, exactly as `docs/testing.md` describes,
 * with the app's raw HTTP surface substituted for the network socket.
 */
export function build_inject_fetch(
  fastify: FastifyInstance
): (url: string | URL, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const headers = to_header_record(init?.headers);
    const target = typeof url === 'string' ? new URL(url) : url;
    const body = typeof init?.body === 'string' ? init.body : undefined;

    const options: InjectOptions = {
      // Cast via InjectOptions['method'] rather than importing fastify's own
      // HTTPMethods type: light-my-request bundles a separate (structurally
      // incompatible, string-branded) copy of that type, and the two don't
      // unify under this repo's strict TS settings.
      method: (init?.method ?? 'GET') as InjectMethod,
      url: target.pathname + target.search,
      headers,
      ...(body !== undefined ? { payload: body } : {}),
    };

    const result = await fastify.inject(options);

    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(result.headers)) {
      if (value === undefined) continue;
      responseHeaders.set(
        key,
        Array.isArray(value) ? value.join(', ') : String(value)
      );
    }

    return new Response(result.rawPayload, {
      status: result.statusCode,
      headers: responseHeaders,
    });
  };
}

function to_header_record(
  headers: RequestInit['headers']
): Record<string, string> {
  const result: Record<string, string> = {};
  if (headers === undefined) return result;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) result[key] = value;
    return result;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[key] = value;
  }
  return result;
}
