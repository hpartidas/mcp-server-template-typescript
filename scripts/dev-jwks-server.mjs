#!/usr/bin/env node
/**
 * Local JWKS for development (README "Local development tokens"): serves
 * the public half of `.dev-keys/` at
 * `http://127.0.0.1:<DEV_JWKS_PORT>/.well-known/jwks.json` (default port
 * 3999), so the server verifies `npm run dev:token` tokens with
 * `AUTH_JWKS_URL` pointed here. Loopback only. Production refuses a
 * non-HTTPS JWKS URL and the development issuer, so it cannot use this.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

import { ensure_dev_keys } from './dev-keys.mjs';

const port = Number(process.env['DEV_JWKS_PORT'] ?? '3999');
const { jwks_path } = await ensure_dev_keys();

const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/.well-known/jwks.json') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(readFileSync(jwks_path));
    return;
  }
  response.writeHead(404).end();
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(
    `dev JWKS at http://127.0.0.1:${port}/.well-known/jwks.json\n`
  );
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
