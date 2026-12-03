import type { HttpCallViolationKind } from './http-call-sites';

/**
 * One entry per file under test/fixtures/lint-gates/src. lint-gates.spec.ts
 * fails if a fixture exists on disk without an entry here, or the reverse,
 * so a fixture cannot be silently skipped.
 *
 * `bypass` names the adversarial-review bypass (1 to 6) or the health
 * exemption the fixture proves. `lint` is the set of rule ids ESLint MUST
 * report (more may appear), `'clean'` means no message at all, and
 * `'unchecked'` means the gate is `tsc` or the architecture scan, not
 * ESLint. `arch` is what the AST check in http-call-sites.ts must report
 * for the file, one entry per violation. `tsc` lists TypeScript diagnostic
 * codes the compiler MUST report.
 *
 * `covers` names the entries of eslint.config.mjs's CALL_LOGGING_BANS this
 * fixture proves (`module:<name>`, `module-prefix:<prefix>`,
 * `global:<name>`, `property:<object.property>`,
 * `named-import:<module>#<export>`, `syntax:<id>`, `rule:<rule id>`).
 * lint-gates.spec.ts reads CALL_LOGGING_BANS from the config and fails
 * unless every entry is covered by a fixture whose source names it.
 */
export interface GateFixture {
  file: string;
  bypass: string;
  lint: string[] | 'clean' | 'unchecked';
  arch?: HttpCallViolationKind[];
  tsc?: number[];
  covers?: string[];
  /** The import or export forms this fixture proves, as
   * `<kind>@<form>` (see REQUIRED_FORMS in lint-gates.spec.ts). */
  forms?: string[];
}

export const GATE_FIXTURES: GateFixture[] = [
  {
    file: 'src/mcp/tools/raw-registration.tool.ts',
    bypass: 'raw SDK registration around ScopedRegistrar (ADR-MCP-0010)',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/prisma-client-static.ts',
    bypass: '1 @prisma/client static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module-prefix:@prisma/'],
    forms: ['module@static'],
  },
  {
    file: 'src/modules/rogue/prisma-client-dynamic.ts',
    bypass: '1 @prisma/client import()',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/prisma-client-require.ts',
    bypass: '1 @prisma/client require()',
    lint: ['@typescript-eslint/no-require-imports', 'no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/prisma-client-reexport.ts',
    bypass: '1 @prisma/client export from',
    lint: ['@typescript-eslint/no-restricted-imports'],
    forms: ['module@export-from'],
  },
  {
    file: 'src/modules/rogue/prisma-adapter.ts',
    bypass: '1 driver adapter',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/rogue/dot-prisma-client.ts',
    bypass: '1 generated .prisma/client',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module-prefix:.prisma/'],
  },
  {
    file: 'src/modules/rogue/pg-driver.ts',
    bypass: '1 pg driver',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:pg'],
  },
  {
    file: 'src/modules/rogue/postgres-driver.ts',
    bypass: '1 postgres driver',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:postgres'],
  },
  {
    file: 'src/modules/rogue/prisma-type-import.ts',
    bypass: '1 control: type-only import',
    lint: 'clean',
  },
  {
    file: 'src/prisma/extra-client.ts',
    bypass: '1 src/prisma is not a blanket exemption',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/prisma/prisma.service.ts',
    bypass: '1 control: prisma.service.ts owns the client',
    lint: 'clean',
  },
  {
    file: 'src/mcp/tools/rogue/global-this-fetch.ts',
    bypass: '2 globalThis.fetch',
    lint: ['no-restricted-globals', 'no-restricted-properties'],
    arch: ['fetch_outside_shared_client'],
    covers: ['global:globalThis', 'property:globalThis.fetch'],
  },
  {
    file: 'src/mcp/tools/rogue/window-fetch.ts',
    bypass: '2 window.fetch',
    lint: ['no-restricted-globals', 'no-restricted-properties'],
    arch: ['fetch_outside_shared_client'],
    covers: ['global:window', 'property:window.fetch'],
  },
  {
    file: 'src/mcp/tools/rogue/self-fetch.ts',
    bypass: '2 self.fetch',
    lint: ['no-restricted-globals', 'no-restricted-properties'],
    arch: ['fetch_outside_shared_client'],
    covers: ['global:self', 'property:self.fetch'],
  },
  {
    file: 'src/mcp/tools/rogue/global-fetch.ts',
    bypass: '2 global.fetch',
    lint: ['no-restricted-globals', 'no-restricted-properties'],
    arch: ['fetch_outside_shared_client'],
    covers: ['global:global', 'property:global.fetch'],
  },
  {
    file: 'src/mcp/tools/rogue/bare-fetch.ts',
    bypass: '2 bare fetch',
    lint: ['no-restricted-globals'],
    arch: ['fetch_outside_shared_client'],
    covers: ['global:fetch'],
  },
  {
    file: 'src/mcp/tools/rogue/tsx-fetch.tsx',
    bypass: '2 bare fetch in a .tsx file',
    lint: ['no-restricted-globals'],
    arch: ['fetch_outside_shared_client'],
  },
  {
    file: 'src/mcp/tools/rogue/element-access-fetch.ts',
    bypass: "2 globalThis['fetch']",
    lint: ['no-restricted-globals', 'no-restricted-properties'],
    arch: ['fetch_outside_shared_client'],
  },
  {
    file: 'src/mcp/tools/rogue/aliased-global-fetch.ts',
    bypass: '2 aliased global object',
    lint: ['no-restricted-globals'],
  },
  {
    file: 'src/mcp/tools/rogue/destructured-fetch.ts',
    bypass: '2 destructured fetch',
    lint: ['no-restricted-globals', 'no-restricted-properties'],
  },
  {
    file: 'src/mcp/tools/rogue/new-function.ts',
    bypass: "2 Function('return this')",
    lint: ['no-new-func'],
    covers: ['rule:no-new-func'],
  },
  {
    file: 'src/mcp/tools/rogue/eval-global.ts',
    bypass: "2 eval('this')",
    lint: ['no-eval'],
    covers: ['rule:no-eval'],
  },
  {
    file: 'src/mcp/tools/rogue/vm-fetch.ts',
    bypass: '2 node:vm evaluating fetch',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/mcp/tools/good/typeof-fetch-type.ts',
    bypass: '2 control: typeof fetch in a type position (no call)',
    lint: 'unchecked',
  },
  {
    file: 'src/mcp/tools/rogue/import-node-http.ts',
    bypass: '3 node:http static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:http'],
  },
  {
    file: 'src/mcp/tools/rogue/import-http.ts',
    bypass: '3 http static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:http'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-https.ts',
    bypass: '3 node:https static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:https'],
  },
  {
    file: 'src/mcp/tools/rogue/import-https.ts',
    bypass: '3 https static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:https'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-http2.ts',
    bypass: '3 node:http2 static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:http2'],
  },
  {
    file: 'src/mcp/tools/rogue/import-http2.ts',
    bypass: '3 http2 static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:http2'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-net.ts',
    bypass: '3 node:net static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:net'],
  },
  {
    file: 'src/mcp/tools/rogue/import-net.ts',
    bypass: '3 net static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:net'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-tls.ts',
    bypass: '3 node:tls static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:tls'],
  },
  {
    file: 'src/mcp/tools/rogue/import-tls.ts',
    bypass: '3 tls static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:tls'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-dgram.ts',
    bypass: '3 node:dgram static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:dgram'],
  },
  {
    file: 'src/mcp/tools/rogue/import-dgram.ts',
    bypass: '3 dgram static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:dgram'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-dns.ts',
    bypass: '3 node:dns static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:dns'],
  },
  {
    file: 'src/mcp/tools/rogue/import-dns.ts',
    bypass: '3 dns static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:dns'],
  },
  {
    file: 'src/mcp/tools/rogue/import-undici.ts',
    bypass: '3 undici static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:undici'],
  },
  {
    file: 'src/mcp/tools/rogue/import-axios.ts',
    bypass: '3 axios static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:axios'],
  },
  {
    file: 'src/mcp/tools/rogue/import-got.ts',
    bypass: '3 got static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:got'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-fetch.ts',
    bypass: '3 node-fetch static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node-fetch'],
  },
  {
    file: 'src/mcp/tools/rogue/import-ky.ts',
    bypass: '3 ky static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:ky'],
  },
  {
    file: 'src/mcp/tools/rogue/import-modelcontextprotocol-client.ts',
    bypass: '3 @modelcontextprotocol/client static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:@modelcontextprotocol/client'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-module.ts',
    bypass: '3 node:module static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:module'],
  },
  {
    file: 'src/mcp/tools/rogue/import-module.ts',
    bypass: '3 module static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:module'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-vm.ts',
    bypass: '3 node:vm static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:vm'],
  },
  {
    file: 'src/mcp/tools/rogue/import-vm.ts',
    bypass: '3 vm static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:vm'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-worker_threads.ts',
    bypass: '3 node:worker_threads static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:node:worker_threads'],
  },
  {
    file: 'src/mcp/tools/rogue/import-worker_threads.ts',
    bypass: '3 worker_threads static import',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:worker_threads'],
  },
  {
    file: 'src/mcp/tools/rogue/dynamic-import-http.ts',
    bypass: '3 import()',
    lint: ['no-restricted-syntax'],
    forms: ['module@dynamic'],
  },
  {
    file: 'src/mcp/tools/rogue/dynamic-import-mcp-client.ts',
    bypass: '3 import() of a scoped package',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/mcp/tools/rogue/computed-import.ts',
    bypass: '3 computed import()',
    lint: ['no-restricted-syntax'],
    forms: ['module@computed-dynamic'],
  },
  {
    file: 'src/mcp/tools/rogue/require-undici.ts',
    bypass: '3 require()',
    lint: ['@typescript-eslint/no-require-imports', 'no-restricted-syntax'],
    forms: ['module@require'],
  },
  {
    file: 'src/mcp/tools/rogue/import-equals-got.ts',
    bypass: '3 import = require()',
    lint: ['@typescript-eslint/no-restricted-imports'],
    forms: ['module@import-equals'],
  },
  {
    file: 'src/mcp/tools/rogue/reexport-axios.ts',
    bypass: '3 export * from',
    lint: ['@typescript-eslint/no-restricted-imports'],
    forms: ['module@export-all'],
  },
  {
    file: 'src/mcp/tools/rogue/create-require.ts',
    bypass: '3 createRequire from node:module',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/mcp/tools/rogue/get-builtin-module.ts',
    bypass: '3 process.getBuiltinModule',
    lint: ['no-restricted-properties'],
    covers: ['property:process.getBuiltinModule'],
  },
  {
    file: 'src/mcp/tools/rogue/module-require.ts',
    bypass: '3 module.require',
    lint: ['no-restricted-properties'],
    covers: ['property:module.require'],
  },
  {
    file: 'src/mcp/tools/rogue/require-call.ts',
    bypass: '3 require.call',
    lint: ['no-restricted-properties'],
    covers: ['property:require.call'],
  },
  {
    file: 'src/mcp/tools/rogue/require-apply.ts',
    bypass: '3 require.apply',
    lint: ['no-restricted-properties'],
    covers: ['property:require.apply'],
  },
  {
    file: 'src/mcp/tools/rogue/require-bind.ts',
    bypass: '3 require.bind',
    lint: ['no-restricted-properties'],
    covers: ['property:require.bind'],
  },
  {
    file: 'src/mcp/tools/rogue/websocket.ts',
    bypass: '3 WebSocket global',
    lint: ['no-restricted-globals'],
    covers: ['global:WebSocket'],
  },
  {
    file: 'src/mcp/tools/rogue/event-source.ts',
    bypass: '3 EventSource global',
    lint: ['no-restricted-globals'],
    covers: ['global:EventSource'],
  },
  {
    file: 'src/mcp/tools/rogue/cts-http.cts',
    bypass: '3 node:http in a .cts file',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/mcp/tools/rogue/mts-undici.mts',
    bypass: '3 undici in a .mts file',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/mcp/tools/rogue/imports-test-file.ts',
    bypass: '3 production source importing a *.test.* file',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/mcp/tools/good/type-import-node-http.ts',
    bypass: '3 control: type-only import',
    lint: 'clean',
  },
  {
    file: 'src/modules/rogue/this-prisma.repository.ts',
    bypass: '4 this.prisma in a subclass',
    lint: 'unchecked',
    tsc: [2339],
  },
  {
    file: 'src/modules/rogue/private-name.repository.ts',
    bypass: '4 this.#prisma in a subclass',
    lint: 'unchecked',
    tsc: [18013],
  },
  {
    file: 'src/modules/rogue/own-constructor.repository.ts',
    bypass: '4 subclass takes its own PrismaService',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/rogue/not-extending.repository.ts',
    bypass: '4 repository class declaration without BaseRepository',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/class-expr.repository.ts',
    bypass: '4 repository class expression without BaseRepository',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/modules/good/good.repository.ts',
    bypass: '4 control: compliant repository',
    lint: 'clean',
  },
  {
    file: 'src/upstream/rogue/rogue-fetch.client.ts',
    bypass: '5 fetch inside the call logger, outside the shared class',
    lint: ['no-restricted-globals'],
    arch: ['fetch_outside_shared_client'],
  },
  {
    file: 'src/upstream/rogue/private-fetch-subclass.client.ts',
    bypass: '5 subclass reaching the raw fetch',
    lint: 'unchecked',
    arch: ['private_fetch_outside_call_logger'],
    tsc: [18013, 7053],
  },
  {
    file: 'src/upstream/upstream-http.client.ts',
    bypass:
      '5 #fetch outside with_call_logging, and a network module, inside the shared class',
    lint: ['@typescript-eslint/no-restricted-imports'],
    arch: [
      'private_fetch_outside_call_logger',
      'private_fetch_outside_call_logger',
    ],
  },
  {
    file: 'src/upstream/good/good.client.ts',
    bypass: '5 control: compliant upstream client',
    lint: 'clean',
  },
  {
    file: 'src/modules/rogue/prisma-service-relative.ts',
    bypass: '6 PrismaService by a relative path',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/rogue/prisma-service-alias.ts',
    bypass: '6 PrismaService by the alias',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/rogue/prisma-service-extension.ts',
    bypass: '6 PrismaService with an extension',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/rogue/prisma-service-dynamic.ts',
    bypass: '6 PrismaService by import()',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/prisma/index.ts',
    bypass: '6 a barrel re-exporting PrismaService',
    lint: ['@typescript-eslint/no-restricted-imports', 'no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/barrel-alias.ts',
    bypass: '6 src/prisma by its alias index',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/rogue/barrel-relative.ts',
    bypass: '6 src/prisma by a relative directory',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/rogue/barrel-index.ts',
    bypass: '6 src/prisma/index explicitly',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/health/health.controller.ts',
    bypass: 'health: the controller importing PrismaService',
    lint: ['@typescript-eslint/no-restricted-imports'],
  },
  {
    file: 'src/modules/health/health-via-check.controller.ts',
    bypass: 'health: control, controller injects PrismaHealthCheck',
    lint: 'clean',
  },
  {
    file: 'src/prisma/prisma-health.check.ts',
    bypass: 'health: control, the unlogged ping inside src/prisma',
    lint: 'clean',
  },
  {
    file: 'src/modules/rogue/via-health-check.service.ts',
    bypass: 'health: reaching the client through PrismaHealthCheck',
    lint: 'unchecked',
    tsc: [2551],
  },
  {
    file: 'src/modules/rogue/pg-pool-driver.ts',
    bypass: '1 pg-pool driver',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:pg-pool'],
  },
  {
    file: 'src/modules/rogue/pg-cursor-driver.ts',
    bypass: '1 any pg- driver package',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module-prefix:pg-'],
  },
  {
    file: 'src/mcp/tools/rogue/import-eventsource.ts',
    bypass: '3 eventsource package',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module:eventsource'],
  },
  {
    file: 'src/mcp/tools/rogue/import-underscore-http-client.ts',
    bypass: '3 _http_client internal alias',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module-prefix:_http_'],
  },
  {
    file: 'src/mcp/tools/rogue/import-underscore-tls-wrap.ts',
    bypass: '3 _tls_wrap internal alias',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module-prefix:_tls_'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-underscore-http-agent.ts',
    bypass: '3 node:_http_agent internal alias',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module-prefix:node:_http_'],
  },
  {
    file: 'src/mcp/tools/rogue/import-node-underscore-tls-common.ts',
    bypass: '3 node:_tls_common internal alias',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['module-prefix:node:_tls_'],
  },
  {
    file: 'src/mcp/tools/rogue/require-main.ts',
    bypass: '3 require.main.require',
    lint: ['no-restricted-properties'],
    covers: ['property:require.main'],
  },
  {
    file: 'src/mcp/tools/rogue/module-parent.ts',
    bypass: '3 module.parent.require',
    lint: ['no-restricted-properties'],
    covers: ['property:module.parent'],
  },
  {
    file: 'src/mcp/tools/rogue/module-constructor.ts',
    bypass: '3 module.constructor._load',
    lint: ['no-restricted-properties'],
    covers: ['property:module.constructor'],
  },
  {
    file: 'src/mcp/tools/rogue/process-main-module.ts',
    bypass: '3 process.mainModule.require',
    lint: ['no-restricted-properties'],
    covers: ['property:process.mainModule'],
  },
  {
    file: 'src/mcp/tools/rogue/create-fetch-with-init.ts',
    bypass: '2 createFetchWithInit from the MCP server package',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['named-import:@modelcontextprotocol/server#createFetchWithInit'],
    forms: [
      'named-import:@modelcontextprotocol/server#createFetchWithInit@static',
    ],
  },
  {
    file: 'src/mcp/tools/rogue/remote-jwks.ts',
    bypass: '3 createRemoteJWKSet outside the JWKS verifier',
    lint: ['@typescript-eslint/no-restricted-imports'],
    covers: ['named-import:jose#createRemoteJWKSet'],
    forms: ['named-import:jose#createRemoteJWKSet@static'],
  },
  {
    file: 'src/mcp/auth/jwks-token.verifier.ts',
    bypass: '3 control: the JWKS verifier may use createRemoteJWKSet',
    lint: 'clean',
  },
  {
    file: 'src/prisma/prisma.module.ts',
    bypass: '6 the Prisma module re-exporting PrismaService',
    lint: ['no-restricted-syntax'],
    covers: ['syntax:reexport-PrismaService'],
    forms: ['syntax:reexport-PrismaService@specifier'],
  },
  {
    file: 'src/common/observability/base.repository.ts',
    bypass: '6 BaseRepository re-exporting an aliased PrismaService import',
    lint: ['no-restricted-syntax'],
    forms: ['syntax:reexport-PrismaService@alias'],
  },
  {
    file: 'src/modules/rogue/export-all-prisma-service.ts',
    bypass: '6 export * from the PrismaService module',
    lint: ['@typescript-eslint/no-restricted-imports', 'no-restricted-syntax'],
    covers: ['syntax:export-all-prisma-service'],
  },
  {
    file: 'src/mcp/tools/rogue/create-fetch-dynamic-member.ts',
    bypass: '2 createFetchWithInit via (await import()).x',
    lint: ['no-restricted-syntax'],
    forms: [
      'named-import:@modelcontextprotocol/server#createFetchWithInit@dynamic-member',
    ],
  },
  {
    file: 'src/mcp/tools/rogue/create-fetch-dynamic-destructure.ts',
    bypass: '2 createFetchWithInit destructured from import()',
    lint: ['no-restricted-syntax'],
    forms: [
      'named-import:@modelcontextprotocol/server#createFetchWithInit@dynamic-destructure',
    ],
  },
  {
    file: 'src/mcp/tools/rogue/remote-jwks-dynamic-member.ts',
    bypass: '3 createRemoteJWKSet via (await import()).x',
    lint: ['no-restricted-syntax'],
    forms: ['named-import:jose#createRemoteJWKSet@dynamic-member'],
  },
  {
    file: 'src/mcp/tools/rogue/remote-jwks-dynamic-destructure.ts',
    bypass: '3 createRemoteJWKSet destructured from import()',
    lint: ['no-restricted-syntax'],
    forms: ['named-import:jose#createRemoteJWKSet@dynamic-destructure'],
  },
  {
    file: 'src/modules/rogue/reexport-alias.ts',
    bypass: '6 re-export of an aliased PrismaService import',
    lint: ['no-restricted-syntax'],
    forms: ['syntax:reexport-PrismaService@alias'],
  },
  {
    file: 'src/modules/rogue/reexport-default.ts',
    bypass: '6 PrismaService as a default export',
    lint: ['no-restricted-syntax'],
    forms: ['syntax:reexport-PrismaService@default'],
  },
  {
    file: 'src/modules/rogue/reexport-variable.ts',
    bypass: '6 PrismaService re-exported through a const',
    lint: ['no-restricted-syntax'],
    forms: ['syntax:reexport-PrismaService@variable'],
  },
  {
    file: 'src/modules/rogue/reexport-namespace.ts',
    bypass: '6 PrismaService re-exported through a namespace import',
    lint: ['no-restricted-syntax'],
    forms: ['syntax:reexport-PrismaService@namespace'],
  },
  {
    file: 'src/mcp/tools/rogue/create-fetch-default.ts',
    bypass: '2 createFetchWithInit through the default export',
    lint: ['no-restricted-syntax'],
    forms: [
      'named-import:@modelcontextprotocol/server#createFetchWithInit@default-import',
    ],
  },
  {
    file: 'src/mcp/tools/rogue/remote-jwks-default.ts',
    bypass: '3 createRemoteJWKSet through { default as jose }',
    lint: ['no-restricted-syntax'],
    forms: ['named-import:jose#createRemoteJWKSet@default-named-import'],
  },
  {
    file: 'src/mcp/tools/rogue/create-fetch-default-named.ts',
    bypass: '2 the SDK default export via { default as sdk }',
    lint: ['no-restricted-syntax'],
    forms: [
      'named-import:@modelcontextprotocol/server#createFetchWithInit@default-named-import',
    ],
  },
  {
    file: 'src/mcp/tools/rogue/create-fetch-default-reexport.ts',
    bypass: '2 export { default as j } from the SDK',
    lint: ['no-restricted-syntax'],
    forms: [
      'named-import:@modelcontextprotocol/server#createFetchWithInit@default-reexport',
    ],
  },
  {
    file: 'src/mcp/tools/rogue/remote-jwks-default-import.ts',
    bypass: "3 import jose from 'jose'",
    lint: ['no-restricted-syntax'],
    forms: ['named-import:jose#createRemoteJWKSet@default-import'],
  },
  {
    file: 'src/mcp/tools/rogue/remote-jwks-default-reexport.ts',
    bypass: "3 export { default } from 'jose'",
    lint: ['no-restricted-syntax'],
    forms: ['named-import:jose#createRemoteJWKSet@default-reexport'],
  },
  {
    file: 'src/modules/rogue/reexport-default-member.ts',
    bypass: '6 export default nsx.PrismaService',
    lint: ['no-restricted-syntax'],
    forms: ['syntax:reexport-PrismaService@default-member'],
  },
  {
    file: 'src/modules/rogue/reexport-variable-member.ts',
    bypass: '6 export const X = nsx.PrismaService',
    lint: ['no-restricted-syntax'],
    forms: ['syntax:reexport-PrismaService@variable-member'],
  },
  {
    file: 'src/modules/rogue/require-prisma-service.ts',
    bypass: '6 PrismaService by require()',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/import-prisma-dir.ts',
    bypass: '6 the src/prisma index by import()',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/require-prisma-dir.ts',
    bypass: '6 the src/prisma index by require()',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/import-test-file.ts',
    bypass: '3 a spec file by import()',
    lint: ['no-restricted-syntax'],
  },
  {
    file: 'src/modules/rogue/require-test-file.ts',
    bypass: '3 a spec file by require()',
    lint: ['no-restricted-syntax'],
  },
];
