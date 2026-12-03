#!/usr/bin/env node
/**
 * Auth proxy for `npm run conformance` only.
 *
 * The official MCP conformance CLI (@modelcontextprotocol/conformance,
 * currently 0.2.0-alpha.11) has no flag or env mechanism to attach a bearer
 * token to the requests it sends (checked via `conformance server --help`
 * and the package README), while this server requires
 * `Authorization: Bearer <token>` on every POST /mcp (ADR-MCP-0001 § Auth).
 * This proxy sits between the suite and the real server: it injects that one
 * header and forwards everything else unchanged — method, path, query,
 * every other header (Host and Origin included, so the server's own
 * DNS-rebinding checks run against what the suite actually sent, not
 * something the proxy rewrote), and the body, with the response streamed
 * back verbatim (so SSE/chunked responses pass through untouched).
 *
 * Node built-ins only, loopback only. This script and the token it injects
 * exist only for local/CI conformance runs; nothing in `src/` references
 * either, and production config has no variable that could load them — the
 * server keeps requiring real auth throughout.
 *
 * Env:
 *   CONFORMANCE_PROXY_PORT   port to listen on (default 3100)
 *   CONFORMANCE_TARGET_PORT  port of the real server being proxied (default 3000)
 *   CONFORMANCE_AUTH_TOKEN   bearer token to inject (required)
 */
import { createServer, request as httpRequest } from 'node:http';

const LISTEN_PORT = Number(process.env['CONFORMANCE_PROXY_PORT'] ?? '3100');
const TARGET_PORT = Number(process.env['CONFORMANCE_TARGET_PORT'] ?? '3000');
const TOKEN = process.env['CONFORMANCE_AUTH_TOKEN'];

if (!TOKEN) {
  process.stderr.write('CONFORMANCE_AUTH_TOKEN is required\n');
  process.exit(1);
}

const server = createServer((req, res) => {
  const headers = { ...req.headers, authorization: `Bearer ${TOKEN}` };

  const upstream = httpRequest(
    {
      hostname: '127.0.0.1',
      port: TARGET_PORT,
      method: req.method,
      path: req.url,
      headers,
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    }
  );

  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain' });
    }
    res.end(`conformance-auth-proxy: upstream error: ${err.message}`);
  });

  req.pipe(upstream);
});

server.listen(LISTEN_PORT, '127.0.0.1', () => {
  process.stdout.write(
    `conformance auth proxy on http://127.0.0.1:${LISTEN_PORT} -> 127.0.0.1:${TARGET_PORT}\n`
  );
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
