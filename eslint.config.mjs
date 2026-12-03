import eslint from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsparser from '@typescript-eslint/parser';
import prettier from 'eslint-config-prettier';

const CHILD_PROCESS_PATHS = [
  {
    name: 'child_process',
    message:
      'child_process is banned under src/ (ADR-MCP-0013 MCP-NFR-SEC-0015 — command injection defense). No tool or service needs to shell out.',
  },
  {
    name: 'node:child_process',
    message:
      'child_process is banned under src/ (ADR-MCP-0013 MCP-NFR-SEC-0015 — command injection defense). No tool or service needs to shell out.',
  },
];

// ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003: calls from this server's own
// code to another system go through the call logger. The gates below block
// the forms listed in CALL_LOGGING_BANS, in production source under src/
// (spec and test files excluded). A form not on the list is outside the
// gates and is caught in review (ADR-MCP-0011 Known Residual Risks).
//
//   Database: the listed database clients and drivers may be imported only
//   in src/prisma/prisma.service.ts. PrismaService may be imported only
//   there, in prisma.module.ts, in prisma-health.check.ts and in
//   BaseRepository, and no file may re-export it. Nothing else may import
//   from src/prisma/ except the module and PrismaHealthCheck.
//   HTTP: the listed globals, properties, network modules, module loaders,
//   HTTP libraries and named imports may not be used in any src/ file.
//   The one exception is the global fetch, allowed only in
//   src/upstream/upstream-http.client.ts, whose #fetch runs inside
//   with_call_logging (test/ci/architecture-gates.spec.ts), and jose's
//   createRemoteJWKSet, allowed only in src/mcp/auth/jwks-token.verifier.ts.
//
// The listed import forms are covered: static import and `export ... from`
// (@typescript-eslint/no-restricted-imports), `import x = require()` (the
// same rule), `require()` (@typescript-eslint/no-require-imports, plus the
// selector below), the listed loader properties (no-restricted-properties),
// and `import()` (selectors below; a non-literal import() is banned so the
// specifier cannot be computed). Importing a *.spec.* or *.test.* file from
// production source is banned, because those files are outside the gates.
//
// test/ci/lint-gates.spec.ts reads CALL_LOGGING_BANS and fails unless a
// fixture proves every entry.
//
// Known unlogged calls, by file (ADR-MCP-0011 MCP-NFR-OBS-0003 and Known
// Residual Risks): the readiness ping in src/prisma/prisma-health.check.ts,
// PrismaService's $connect/$disconnect at startup and shutdown in
// src/prisma/prisma.service.ts, and jose's JWKS fetch in
// src/mcp/auth/jwks-token.verifier.ts.

const OBS_REF = 'ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0003';

/** Every banned name, as data. lint-gates.spec.ts reads this export and
 * requires a fixture for each entry. */
export const CALL_LOGGING_BANS = {
  db_modules: ['pg', 'pg-pool', 'postgres'],
  // `pg-` covers the pg driver's own packages (pg-pool, pg-cursor, ...).
  db_module_prefixes: ['@prisma/', '.prisma/', 'pg-'],
  network_modules: [
    'node:http',
    'http',
    'node:https',
    'https',
    'node:http2',
    'http2',
    'node:net',
    'net',
    'node:tls',
    'tls',
    'node:dgram',
    'dgram',
    'node:dns',
    'dns',
    'undici',
    'axios',
    'got',
    'node-fetch',
    'ky',
    '@modelcontextprotocol/client',
    'eventsource',
    // Module loaders and code evaluators reach the modules above by name.
    'node:module',
    'module',
    'node:vm',
    'vm',
    'node:worker_threads',
    'worker_threads',
  ],
  // Node's internal aliases for the HTTP and TLS machinery (`_http_client`,
  // `_tls_wrap`, ...). `_stream_*` opens nothing.
  network_module_prefixes: ['_http_', '_tls_', 'node:_http_', 'node:_tls_'],
  globals: [
    'fetch',
    'globalThis',
    'window',
    'self',
    'global',
    'WebSocket',
    'EventSource',
  ],
  properties: [
    'globalThis.fetch',
    'window.fetch',
    'self.fetch',
    'global.fetch',
    'process.getBuiltinModule',
    'module.require',
    'require.call',
    'require.apply',
    'require.bind',
    'require.main',
    'module.parent',
    'module.constructor',
    'process.mainModule',
  ],
  // `<module>#<export>`: one export banned, the rest of the module allowed.
  named_imports: [
    // createFetchWithInit() with no arguments returns the global fetch.
    '@modelcontextprotocol/server#createFetchWithInit',
    // Allowed only in the JWKS verifier (JWKS_VERIFIER below).
    'jose#createRemoteJWKSet',
  ],
  // no-restricted-syntax ids: re-exporting PrismaService, which would give
  // a barrel around the import ban.
  syntax: ['reexport-PrismaService', 'export-all-prisma-service'],
  rules: ['no-eval', 'no-new-func'],
};

const SOURCE_EXT = '{ts,tsx,mts,cts}';
const SRC_FILES = `src/**/*.${SOURCE_EXT}`;
const SPEC_FILES = [
  `src/**/*.spec.${SOURCE_EXT}`,
  `src/**/*.test.${SOURCE_EXT}`,
];
const BASE_REPOSITORY = 'src/common/observability/base.repository.ts';
const UPSTREAM_HTTP_CLIENT = 'src/upstream/upstream-http.client.ts';
const PRISMA_SERVICE_FILE = 'src/prisma/prisma.service.ts';
const JWKS_VERIFIER = 'src/mcp/auth/jwks-token.verifier.ts';
const PRISMA_CONSUMER_FILES = [
  'src/prisma/prisma.module.ts',
  'src/prisma/prisma-health.check.ts',
];

/** Escapes regex metacharacters. `/` is left alone: it is not special in a
 * RegExp source, and esquery_regex rewrites it for selectors. */
function escape_re(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function module_re(names) {
  return `^(${names.map(escape_re).join('|')})(/|$)`;
}

// Import-specifier regexes, shared by the static-import rule and the
// import()/require() selectors so the two can never disagree.
const EXT_RE = '(\\.[cm]?[jt]sx?)?';
const PRISMA_SERVICE_RE = `(^|/)prisma\\.service${EXT_RE}$`;
const PRISMA_DIR_RE = `(^|/)prisma(/(?!(prisma\\.module|prisma-health\\.check)${EXT_RE}$).*)?$`;
const DB_DRIVER_RE = `^(${CALL_LOGGING_BANS.db_module_prefixes.map(escape_re).join('|')})|${module_re(CALL_LOGGING_BANS.db_modules)}`;
const NETWORK_MODULE_RE = `${module_re(CALL_LOGGING_BANS.network_modules)}|^(${CALL_LOGGING_BANS.network_module_prefixes.map(escape_re).join('|')})`;
const TEST_FILE_RE = `\\.(spec|test)${EXT_RE}$`;

const PRISMA_SERVICE_PATTERN = {
  // Names this pattern's import()/require() selectors ([form: ...]).
  id: 'prisma-service',
  regex: PRISMA_SERVICE_RE,
  message: `PrismaService may be imported only in src/prisma/prisma.module.ts, prisma-health.check.ts and BaseRepository (${OBS_REF}). Extend BaseRepository and query through logged_db_call.`,
};
const PRISMA_DIR_PATTERN = {
  // Names this pattern's import()/require() selectors ([form: ...]).
  id: 'prisma-dir',
  regex: PRISMA_DIR_RE,
  message: `Only PrismaModule and PrismaHealthCheck may be imported from src/prisma/, never an index or barrel (${OBS_REF}).`,
};
const DB_DRIVER_PATTERN = {
  // Names this pattern's import()/require() selectors ([form: ...]).
  id: 'db-driver',
  regex: DB_DRIVER_RE,
  // Types (Prisma.WidgetWhereInput, a row type) cannot open a connection.
  allowTypeImports: true,
  message: `A database client or driver may be imported only in ${PRISMA_SERVICE_FILE} (${OBS_REF}). Extend BaseRepository and query through logged_db_call.`,
};
const NETWORK_MODULE_PATTERN = {
  // Names this pattern's import()/require() selectors ([form: ...]).
  id: 'network-module',
  regex: NETWORK_MODULE_RE,
  // `import type { IncomingMessage } from 'node:http'` cannot make a call.
  allowTypeImports: true,
  message: `Network modules, module loaders and HTTP libraries may not be used under src/ (${OBS_REF}). Send the request through UpstreamHttpClient.send.`,
};
const TEST_FILE_PATTERN = {
  // Names this pattern's import()/require() selectors ([form: ...]).
  id: 'test-file',
  regex: TEST_FILE_RE,
  message: `Production source may not import a *.spec.* or *.test.* file (${OBS_REF}): those files are outside the call-logging gates.`,
};

/** `paths` entries for CALL_LOGGING_BANS.named_imports, minus `allowed`. */
function named_import_paths(allowed) {
  const byModule = new Map();
  for (const entry of CALL_LOGGING_BANS.named_imports) {
    if (allowed.includes(entry)) continue;
    const [name, importName] = entry.split('#');
    byModule.set(name, [...(byModule.get(name) ?? []), importName]);
  }
  return [...byModule].map(([name, importNames]) => ({
    name,
    importNames,
    message: `${importNames.join(', ')} from ${name} is banned under src/ (${OBS_REF}): it makes network calls outside the call logger.`,
  }));
}

/** One @typescript-eslint/no-restricted-imports value. Flat config replaces
 * a rule's whole option per file, never merges it, so every block states
 * its complete set. */
function restricted_imports(patterns, allowedNamed = []) {
  return [
    'error',
    {
      paths: [...CHILD_PROCESS_PATHS, ...named_import_paths(allowedNamed)],
      // `id` names selectors only; the rule accepts no such option.
      patterns: patterns.map(({ id: _id, ...p }) => p),
    },
  ];
}

/** esquery reads a regex literal up to the next `/`, with no escapes, so a
 * `/` inside the pattern is written as `\x2F`, which RegExp reads as `/`. */
function esquery_regex(re) {
  return re.replaceAll('/', '\\x2F');
}

/** no-restricted-syntax selectors for import() and require(), for the same
 * patterns as the file's no-restricted-imports value. */
function dynamic_import_selectors(patterns) {
  const out = [
    {
      selector: 'ImportExpression[source.type!="Literal"]',
      message: `import() must take a string literal under src/ (${OBS_REF}), so a restricted module cannot be loaded by a computed name. [form: computed-import]`,
    },
  ];
  for (const { id, regex } of patterns) {
    const re = esquery_regex(regex);
    out.push(
      {
        selector: `ImportExpression[source.value=/${re}/]`,
        message: `This module is restricted under src/ (${OBS_REF}); import() does not bypass the ban. [form: import-${id}]`,
      },
      {
        selector: `CallExpression[callee.name="require"][arguments.0.value=/${re}/]`,
        message: `This module is restricted under src/ (${OBS_REF}); require() does not bypass the ban. [form: require-${id}]`,
      }
    );
  }
  return out;
}

/** CALL_LOGGING_BANS.syntax: no file may re-export PrismaService, under
 * any name, as a default, or through `export *` of its module. */
// Each selector's message names its form (`[form: ...]`), so the per-form
// coverage test in lint-gates.spec.ts proves each selector on its own.
const REEXPORT_SELECTORS = [
  // export { PrismaService } / export { PrismaService as Db }
  ['specifier', 'ExportSpecifier[local.name="PrismaService"]'],
  // export default PrismaService / export default ns.PrismaService
  ['default', 'ExportDefaultDeclaration[declaration.name="PrismaService"]'],
  [
    'default-member',
    'ExportDefaultDeclaration[declaration.property.name="PrismaService"]',
  ],
  // export const Db = PrismaService / = ns.PrismaService
  [
    'variable',
    'ExportNamedDeclaration VariableDeclarator[init.name="PrismaService"]',
  ],
  [
    'variable-member',
    'ExportNamedDeclaration VariableDeclarator[init.property.name="PrismaService"]',
  ],
  // import { PrismaService as Db }: an alias exists only to hide the name
  // from the selectors above (export { Db }).
  [
    'alias',
    'ImportSpecifier[imported.name="PrismaService"][local.name!="PrismaService"]',
  ],
  // import * as ns from './prisma.service': ns.PrismaService is the same
  // class under a name the selectors cannot follow.
  [
    'namespace',
    `ImportDeclaration[source.value=/${esquery_regex(PRISMA_SERVICE_RE)}/] > ImportNamespaceSpecifier`,
  ],
  [
    'export-all',
    `ExportAllDeclaration[source.value=/${esquery_regex(PRISMA_SERVICE_RE)}/]`,
  ],
].map(([form, selector]) => ({
  selector,
  message: `PrismaService may not be re-exported (${OBS_REF}): a re-export is a barrel around the import ban. [form: ${form}]`,
}));

/** A module with a banned named export can be reached around the
 * named-import ban: through import() (`(await import(m)).x`, destructuring)
 * and through its default export (`import m from ...; m.x`, `import {
 * default as m }`, `export { default } from`). All of those are banned
 * outside the file allowed to use the export. */
function named_import_dynamic_selectors(allowedNamed) {
  const modules = new Set(
    CALL_LOGGING_BANS.named_imports
      .filter((entry) => !allowedNamed.includes(entry))
      .map((entry) => entry.split('#')[0])
  );
  return [...modules].flatMap((name) => [
    {
      selector: `ImportExpression[source.value="${name}"]`,
      message: `import() of ${name} is banned under src/ (${OBS_REF}): it reaches a banned export (CALL_LOGGING_BANS.named_imports) around the named-import ban. [form: dynamic:${name}]`,
    },
    ...[
      [
        'default-import',
        `ImportDeclaration[source.value="${name}"] > ImportDefaultSpecifier`,
      ],
      [
        'default-named-import',
        `ImportDeclaration[source.value="${name}"] > ImportSpecifier[imported.name="default"]`,
      ],
      [
        'default-reexport',
        `ExportNamedDeclaration[source.value="${name}"] > ExportSpecifier[local.name="default"]`,
      ],
    ].map(([form, selector]) => ({
      selector,
      message: `The default export of ${name} is banned under src/ (${OBS_REF}): it reaches a banned export (CALL_LOGGING_BANS.named_imports) around the named-import ban. [form: ${form}:${name}]`,
    })),
  ]);
}

// ADR-MCP-0010 MCP-FR-0008 / A1 MCP-NFR-SEC-0018, defense in depth: the
// dispatch check in McpHttpGuard is the primary scope control. Tools,
// resources and prompts reach the application server only through
// ScopedRegistrar, which builds each scope challenge from TOOL_SCOPES /
// RESOURCE_SCOPES / PROMPT_SCOPES. A raw SDK registration call anywhere
// else could carry its own challenge or none. REGISTRAR_FILES are the
// exceptions.
const REGISTRATION_SELECTORS = [
  {
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(registerTool|registerResource|registerPrompt|tool|resource|prompt)$/]",
    message:
      'Register tools, resources and prompts through ScopedRegistrar (src/mcp/scope-registration.ts), never on the SDK server directly (ADR-MCP-0010 MCP-FR-0008). [form: raw-registration]',
  },
];
const REGISTRAR_FILES = [
  'src/mcp/scope-registration.ts',
  // Registers and removes one placeholder of each kind; holds nothing.
  'src/mcp/auth/unlisted-server.ts',
];

/** The import rule, the matching import()/require() selectors, the
 * PrismaService re-export ban, and the raw-registration ban, which apply
 * in every src/ file. `registration: false` lifts the last one, for
 * REGISTRAR_FILES only. */
function import_gates(
  patterns,
  extraSyntax = [],
  allowedNamed = [],
  { registration = true } = {}
) {
  return {
    '@typescript-eslint/no-restricted-imports': restricted_imports(
      patterns,
      allowedNamed
    ),
    'no-restricted-syntax': [
      'error',
      ...extraSyntax,
      ...(registration ? REGISTRATION_SELECTORS : []),
      ...REEXPORT_SELECTORS,
      ...named_import_dynamic_selectors(allowedNamed),
      ...dynamic_import_selectors(patterns),
    ],
  };
}

const REPOSITORY_EXTENDS_SELECTORS = [
  'ClassDeclaration',
  'ClassExpression',
].map((node) => ({
  selector: `${node}:not([superClass.name="BaseRepository"])`,
  message: `Every class in a *.repository.ts file must extend BaseRepository (${OBS_REF}), so its queries run inside logged_db_call. [form: repository-${node}]`,
}));

const RESTRICTED_GLOBALS = CALL_LOGGING_BANS.globals.map((name) => ({
  name,
  message:
    name === 'fetch'
      ? `fetch may be called only in ${UPSTREAM_HTTP_CLIENT} (${OBS_REF}). Send the request through UpstreamHttpClient.`
      : `${name} is banned under src/ (${OBS_REF}): it opens a connection or reaches fetch around the ban. Banning the global object itself closes aliasing.`,
}));

const RESTRICTED_PROPERTIES = CALL_LOGGING_BANS.properties.map((entry) => {
  const [object, property] = entry.split('.');
  return {
    object,
    property,
    message: `${entry} is banned under src/ (${OBS_REF}): it reaches fetch or loads a restricted module around the ban.`,
  };
});

const ALL_IMPORT_PATTERNS = [
  PRISMA_SERVICE_PATTERN,
  PRISMA_DIR_PATTERN,
  DB_DRIVER_PATTERN,
  NETWORK_MODULE_PATTERN,
  TEST_FILE_PATTERN,
];

export default [
  eslint.configs.recommended,
  {
    files: [`**/*.${SOURCE_EXT}`],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        project: './tsconfig.eslint.json',
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
      globals: {
        console: 'readonly',
        process: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        setTimeout: 'readonly',
        setInterval: 'readonly',
        clearTimeout: 'readonly',
        clearInterval: 'readonly',
        // Web-standard globals used by the MCP SDK boundary (Request/Response
        // objects, upstream fetch) and available on Node 24 — see ADR-MCP-0001.
        fetch: 'readonly',
        Request: 'readonly',
        Response: 'readonly',
        Headers: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      ...tseslint.configs['recommended-type-checked'].rules,

      // TypeScript specific
      '@typescript-eslint/explicit-function-return-type': [
        'error',
        {
          allowExpressions: true,
          allowTypedFunctionExpressions: true,
        },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/prefer-nullish-coalescing': 'error',
      '@typescript-eslint/prefer-optional-chain': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
          fixStyle: 'inline-type-imports',
        },
      ],

      // Error handling
      '@typescript-eslint/only-throw-error': 'error',

      // NestJS uses parameter decorators heavily; ensure they're allowed
      '@typescript-eslint/parameter-properties': 'off',

      // General
      // TypeScript (via the parser + tsc build/type-check) already catches
      // undefined identifiers, including ambient global TYPES (Request,
      // RequestInit, ...) that base ESLint's no-undef cannot see — the
      // standard typescript-eslint guidance is to disable it.
      'no-undef': 'off',
      'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
    },
  },
  {
    // ADR-MCP-0013 MCP-NFR-SEC-0015: command injection defense. Nothing
    // under src/ needs to shell out; a tool that ever did would let a
    // model-filled argument reach a shell (OWASP MCP05). Scoped to src/ only
    // (scripts/check-no-nul.mjs legitimately shells out). CHILD_PROCESS_PATHS
    // rides in every no-restricted-imports value below, spec files included.
    //
    // Plus the call-logging gates (see the comment above OBS_REF): every
    // listed form, for production source under src/. The blocks after this
    // one lift one ban each, for the exact files that need it.
    files: [SRC_FILES],
    ignores: SPEC_FILES,
    rules: {
      ...import_gates(ALL_IMPORT_PATTERNS),
      'no-restricted-globals': ['error', ...RESTRICTED_GLOBALS],
      'no-restricted-properties': ['error', ...RESTRICTED_PROPERTIES],
      // Function('return this')() and eval reach the global object without
      // naming it.
      'no-eval': 'error',
      'no-new-func': 'error',
    },
  },
  {
    // PrismaService itself: the only file that may import the Prisma client
    // and the driver adapter.
    files: [PRISMA_SERVICE_FILE],
    rules: import_gates([
      PRISMA_DIR_PATTERN,
      NETWORK_MODULE_PATTERN,
      TEST_FILE_PATTERN,
    ]),
  },
  {
    // PrismaModule provides PrismaService and PrismaHealthCheck, and
    // PrismaHealthCheck holds the client in an ES private field for the
    // unlogged readiness ping. BaseRepository holds it the same way and hands
    // it out only inside logged_db_call. None of them may import a client or
    // driver, and none may re-export PrismaService.
    files: [...PRISMA_CONSUMER_FILES, BASE_REPOSITORY],
    rules: import_gates([
      DB_DRIVER_PATTERN,
      NETWORK_MODULE_PATTERN,
      TEST_FILE_PATTERN,
    ]),
  },
  {
    // The one shared HTTP class: the global fetch is allowed here and
    // nowhere else. #fetch needs nothing more, so the network modules, the
    // other globals and the loader properties stay banned here too.
    files: [UPSTREAM_HTTP_CLIENT],
    rules: {
      ...import_gates(ALL_IMPORT_PATTERNS),
      'no-restricted-globals': [
        'error',
        ...RESTRICTED_GLOBALS.filter((g) => g.name !== 'fetch'),
      ],
      'no-restricted-properties': [
        'error',
        ...RESTRICTED_PROPERTIES.filter((p) => p.property !== 'fetch'),
      ],
    },
  },
  {
    // The JWKS verifier may import jose's createRemoteJWKSet, whose JWKS
    // fetch is a known unlogged call (ADR-MCP-0011 Known Residual Risks).
    files: [JWKS_VERIFIER],
    rules: import_gates(ALL_IMPORT_PATTERNS, [], ['jose#createRemoteJWKSet']),
  },
  {
    // Every class in a *.repository.ts file, declaration or expression,
    // extends BaseRepository, so its only route to the client is
    // logged_db_call. BaseRepository's own file is the one declaration that
    // cannot extend itself.
    files: [`src/**/*.repository.${SOURCE_EXT}`],
    ignores: [BASE_REPOSITORY, ...SPEC_FILES],
    rules: import_gates(ALL_IMPORT_PATTERNS, REPOSITORY_EXTENDS_SELECTORS),
  },
  {
    // Spec files mock and override PrismaService, spy on globalThis.fetch
    // and build real clients for integration tests, so only the
    // child_process ban applies to them.
    files: SPEC_FILES,
    rules: {
      '@typescript-eslint/no-restricted-imports': restricted_imports([]),
    },
  },
  {
    // The registrar and the empty unlisted server are the only files that
    // call the SDK registration methods (REGISTRATION_SELECTORS). Every
    // other gate still applies to them.
    files: REGISTRAR_FILES,
    rules: import_gates(ALL_IMPORT_PATTERNS, [], [], { registration: false }),
  },
  {
    // Test files: Jest globals + looser unsafe-* and explicit-return-type rules
    files: [`**/*.spec.${SOURCE_EXT}`, `**/*.test.${SOURCE_EXT}`],
    languageOptions: {
      globals: {
        describe: 'readonly',
        it: 'readonly',
        test: 'readonly',
        expect: 'readonly',
        beforeAll: 'readonly',
        beforeEach: 'readonly',
        afterAll: 'readonly',
        afterEach: 'readonly',
        jest: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      // Misfires on jest mock assertions like expect(service.$connect)
      // — there is no `this` to unbind in a mock reference.
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  {
    ignores: [
      // Lint-gate fixtures violate these rules on purpose. They are linted
      // only by test/ci/lint-gates.spec.ts, with the fixture root as cwd.
      'test/fixtures/**',
      'dist/**',
      'node_modules/**',
      'coverage/**',
      '**/*.js',
      '**/*.mjs',
      'jest.config.ts',
      'jest.integration.config.ts',
    ],
  },
  prettier,
];
