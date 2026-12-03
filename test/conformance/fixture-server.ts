/**
 * Standalone, real, listening server for the MCP conformance job — run with
 * ts-node only (`npm run conformance:fixture-server`), never built, never
 * reachable from `dist/main.js` (tsconfig.build.json excludes `test/`
 * entirely, see fixture-isolation.spec.ts).
 *
 * The official MCP conformance suite's scenarios expect a reference
 * "everything" server (fixed tool/resource/prompt names — see
 * conformance-fixtures.ts). This server is the real chassis (the real
 * AppModule, the real McpModule, the real auth guard, the real
 * ScopedRegistrar) with those fixtures registered, so the suite exercises
 * actual production wiring instead of a stub. Auth stays ON: the
 * conformance job's auth proxy (scripts/conformance-auth-proxy.mjs) injects
 * a real bearer token in front of this server exactly as it does in front
 * of a production build.
 *
 * ## Why this file is almost all `require()`, not `import`
 *
 * `TOOL_SCOPES` / `RESOURCE_SCOPES` / `PROMPT_SCOPES` (src/mcp/tools/
 * tool-scopes.ts) are read by THREE independent modules at their own
 * top-level `import` — the dispatch guard (dispatch-scope.ts), the
 * registrar (scope-registration.ts) and the startup scope-grammar check
 * (mcp.module.ts) — all via Node's ordinary CJS module cache, keyed by the
 * ONE resolved absolute path every one of them shares. The e2e test suite
 * gets the same effect for its own fixtures via `jest.mock`, which Jest
 * implements by substituting its OWN module registry before the mocked
 * specifier is ever required for real. Outside Jest, there is no such
 * registry — but Node's `require.cache` IS that registry, and nothing stops
 * seeding it ourselves, UNCHANGED, before anything else asks for it.
 *
 * The one hazard: a plain ES `import` statement is hoisted above every
 * other top-level statement IN THE FILE THAT WRITES IT, regardless of
 * source order — so an ordinary `import { McpServerFactory } from
 * '@/mcp/mcp-server.factory'` at the top of this file would execute (and
 * so cache the UNPATCHED tool-scopes module) before the patch below ever
 * runs. `require()` has no such hoisting: it runs exactly where it is
 * written. So everything that transitively touches tool-scopes is loaded
 * with `require()`, strictly AFTER the patch, and only `import type`
 * (erased at compile time, never a runtime load) is used for anything
 * earlier in the file.
 *
 * Nothing under src/ is changed by any of this: the patch lives entirely in
 * this process's own module cache, and a second process (dist/main.js,
 * `npm test`, any other script) never shares it.
 */
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type * as PlatformFastifyModule from '@nestjs/platform-fastify';
import type { TestingModule } from '@nestjs/testing';
import type * as TestingModuleNs from '@nestjs/testing';
import type * as AppModuleNs from '@/app.module';
import type * as McpServerFactoryModule from '@/mcp/mcp-server.factory';
import type * as ToolScopesModule from '@/mcp/tools/tool-scopes';

import { with_conformance_fixture_scopes } from './conformance-fixture-scopes';
import type * as ConformanceFactoryModule from './conformance-mcp-server.factory';

// --- Step 1: patch the shared tool-scopes module, before anything else can
// require it for real. ---------------------------------------------------
const tool_scopes_path = require.resolve('@/mcp/tools/tool-scopes');
// See the module doc above: this MUST be require(), not import, to run
// before the chassis requires below.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const actual_tool_scopes = require(tool_scopes_path) as typeof ToolScopesModule;
Object.assign(
  actual_tool_scopes,
  with_conformance_fixture_scopes(actual_tool_scopes)
);

// --- Step 2: now load the chassis. Every later require() of
// '@/mcp/tools/tool-scopes' (from dispatch-scope.ts, scope-registration.ts,
// mcp.module.ts) resolves to the SAME cached, already-patched object. ------
/* eslint-disable @typescript-eslint/no-require-imports -- see module doc */
const { FastifyAdapter } =
  require('@nestjs/platform-fastify') as typeof PlatformFastifyModule;
const { Test } = require('@nestjs/testing') as typeof TestingModuleNs;
const { AppModule } = require('@/app.module') as typeof AppModuleNs;
const { McpServerFactory } =
  require('@/mcp/mcp-server.factory') as typeof McpServerFactoryModule;
const { ConformanceMcpServerFactory } =
  require('./conformance-mcp-server.factory') as typeof ConformanceFactoryModule;
/* eslint-enable @typescript-eslint/no-require-imports */

async function main(): Promise<void> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(McpServerFactory)
    .useClass(ConformanceMcpServerFactory)
    .compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter()
  );
  app.enableShutdownHooks();

  const port = Number(process.env['PORT'] ?? '3000');
  const host = process.env['HOST'] ?? '127.0.0.1';
  await app.listen(port, host);
  // Deliberate: this is a standalone CLI entry point (never imported by
  // src/), so a console line here is the operator-facing output, not an
  // application log line subject to the pino/redaction rules.
  // eslint-disable-next-line no-console
  console.log(`conformance fixture server on http://${host}:${port}/mcp`);
}

main().catch((err: unknown) => {
  console.error('conformance fixture server failed to start', err);
  process.exit(1);
});
