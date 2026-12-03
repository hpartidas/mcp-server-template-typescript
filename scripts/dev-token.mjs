#!/usr/bin/env node
/**
 * `npm run dev:token`: print one access token for local development
 * (README "Local development tokens"). Signed with the local key pair in
 * `.dev-keys/` (see dev-keys.mjs), with the `typ: at+jwt` header the
 * server requires, for the development issuer and this server's local
 * URL.
 *
 * Flags (all optional):
 *   --sub <subject>    default dev-user
 *   --scope "<a:read b:read>"  default every scope this server declares
 *                      (TOOL_SCOPES/RESOURCE_SCOPES/PROMPT_SCOPES in
 *                      src/mcp/tools/tool-scopes.ts)
 *   --tenant <value>   attaches AUTH_TENANT_CLAIM's claim with this value;
 *                      needs AUTH_TENANT_CLAIM set in the environment
 *   --no-tenant        omit the tenant claim even if AUTH_TENANT_CLAIM is set
 *                      (to see 403 not_linked)
 *   --ttl <seconds>    default 3600
 *
 * Environment: AUTH_ISSUER, MCP_RESOURCE_URL and AUTH_TENANT_CLAIM, when
 * set, must match the server's; the defaults match the local setup. Only
 * the token is printed.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { SignJWT } from 'jose';

import { DEV_ISSUER, DEV_RESOURCE_URL, ensure_dev_keys } from './dev-keys.mjs';

// Every scope this template's tools, resources and prompts declare
// (src/mcp/tools/tool-scopes.ts's DECLARED_SCOPES), space-joined in
// declaration order. test/scripts/dev-token-scope-parity.spec.ts fails the
// build the moment this drifts from that file — never hand-edit one
// without the other.
export const DEFAULT_SCOPE = 'widgets:read widgets:write upstream:read';
export const DEFAULT_TENANT_VALUE = 'dev-tenant';

/** Pure: parses argv into the raw flag values, no signing or file access. */
export function parse_token_flags(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      sub: { type: 'string', default: 'dev-user' },
      scope: { type: 'string', default: DEFAULT_SCOPE },
      tenant: { type: 'string' },
      'no-tenant': { type: 'boolean', default: false },
      ttl: { type: 'string', default: '3600' },
    },
    strict: true,
  });
  return values;
}

/**
 * Pure: builds the JWT claims and header inputs from parsed flags and an
 * environment object, with no signing or filesystem access, so the
 * mapping is unit-testable on its own (test/scripts/dev-token.spec.ts).
 * Throws a plain Error with a message meant for a terminal, never a stack
 * trace the caller has to parse.
 */
export function build_token_request(flags, env) {
  const ttl = Number(flags.ttl);
  if (!Number.isInteger(ttl) || ttl <= 0) {
    throw new Error('--ttl must be a positive whole number of seconds');
  }

  const tenant_claim = env['AUTH_TENANT_CLAIM'];
  if (flags.tenant !== undefined && !tenant_claim) {
    throw new Error(
      '--tenant needs AUTH_TENANT_CLAIM set in the environment (the claim name to attach it under is not configured)'
    );
  }

  const claims = { scope: flags.scope };
  if (tenant_claim && !flags['no-tenant']) {
    claims[tenant_claim] = flags.tenant ?? DEFAULT_TENANT_VALUE;
  }

  return {
    issuer: env['AUTH_ISSUER'] ?? DEV_ISSUER,
    audience: env['MCP_RESOURCE_URL'] ?? DEV_RESOURCE_URL,
    subject: flags.sub,
    ttl,
    claims,
  };
}

async function main() {
  const flags = parse_token_flags(process.argv.slice(2));
  let request;
  try {
    request = build_token_request(flags, process.env);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
    return;
  }

  const { private_key, kid, alg } = await ensure_dev_keys();
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT(request.claims)
    .setProtectedHeader({ alg, kid, typ: 'at+jwt' })
    .setIssuer(request.issuer)
    .setAudience(request.audience)
    .setSubject(request.subject)
    .setIssuedAt(now)
    .setExpirationTime(now + request.ttl)
    .sign(private_key);

  process.stdout.write(`${token}\n`);
}

// Only run the script when invoked directly (`node scripts/dev-token.mjs`),
// never when another module imports its exports — the pure functions above
// are tested exactly that way (test/scripts/dev-token.spec.ts).
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  await main();
}
