import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import type { FastifyInstance } from 'fastify';
import type { JWTVerifyGetKey } from 'jose';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import { __resetOutOfContextForTests } from 'nestjs-pino/PinoLogger';

import { AppModule, buildPinoHttpOptions } from '@/app.module';
import { ConfigService } from '@/config/config.service';
import { JwksTokenVerifier } from '@/mcp/auth/jwks-token.verifier';
import { PrismaService } from '@/prisma/prisma.service';
import { ExampleDirectoryClient } from '@/upstream/example-directory/example-directory.client';
import { WidgetsRepository } from '@/modules/widgets/widgets.repository';

import { FakeWidgetsRepository } from './fake-widgets-repository';
import {
  generate_test_keypair,
  mint_test_token,
  static_keyset,
  type MintTokenOptions,
  type TestKeyPair,
} from './test-tokens';

// Matches the dev defaults in config.schema.ts — real values, not secrets
// (this is a local/test-only issuer and resource).
export const TEST_ISSUER = 'https://dev-issuer.example.test';
export const TEST_RESOURCE_URL = 'http://localhost:3000/mcp';

/** A JwksTokenVerifier subclass that verifies against a local, in-test
 * keypair instead of fetching a remote JWKS — the seam
 * JwksTokenVerifier.create_key_set exists for exactly this. */
class TestJwksTokenVerifier extends JwksTokenVerifier {
  static keyset: JWTVerifyGetKey;

  protected override create_key_set(): JWTVerifyGetKey {
    return TestJwksTokenVerifier.keyset;
  }
}

/** An in-memory pino destination — same shape `logging.e2e.spec.ts` builds
 * for a standalone pino instance, but wired through the real app's DI so it
 * captures whatever the REAL running app writes: pino-http's own
 * "request completed" line, base fields, real redaction, and (since
 * ADR-MCP-0011 MCP-NFR-OBS-0001) McpRequestLogger's `mcp.request` line. */
export interface CapturedLog {
  chunks: string[];
  write(chunk: string): boolean;
}

function make_log_capture(): CapturedLog {
  const chunks: string[] = [];
  return {
    chunks,
    write(chunk: string): boolean {
      chunks.push(chunk);
      return true;
    },
  };
}

export interface McpTestHarness {
  app: NestFastifyApplication;
  fastify: FastifyInstance;
  keys: TestKeyPair;
  repository: FakeWidgetsRepository;
  directoryClient: { lookup: jest.Mock };
  /** Mint a token trusted by this harness's server (same keypair, matching
   * issuer/audience by default). */
  mintToken(opts?: Partial<MintTokenOptions>): Promise<string>;
  /** Every captured log line this app has written so far, parsed as JSON,
   * in write order. */
  logLines(): Record<string, unknown>[];
  close(): Promise<void>;
}

export async function build_mcp_test_app(
  customize?: (builder: TestingModuleBuilder) => TestingModuleBuilder,
  sharedKeys?: TestKeyPair
): Promise<McpTestHarness> {
  const keys = sharedKeys ?? (await generate_test_keypair());
  TestJwksTokenVerifier.keyset = static_keyset(keys.publicKey);

  const repository = new FakeWidgetsRepository();
  const directoryClient = { lookup: jest.fn() };
  const capturedLog = make_log_capture();
  // nestjs-pino caches its out-of-context logger as a MODULE-LEVEL
  // singleton on first construction (see PinoLogger.js) — without this
  // reset, every app built after the first in a test file would silently
  // keep writing to the FIRST app's stream instead of its own.
  __resetOutOfContextForTests();

  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useValue({})
    .overrideProvider(WidgetsRepository)
    .useValue(repository)
    .overrideProvider(JwksTokenVerifier)
    .useClass(TestJwksTokenVerifier)
    .overrideProvider(ExampleDirectoryClient)
    .useValue(directoryClient)
    .overrideProvider(PARAMS_PROVIDER_TOKEN)
    .useFactory({
      factory: (config: ConfigService) => ({
        pinoHttp: buildPinoHttpOptions(
          config.config.nodeEnv,
          false,
          capturedLog
        ),
      }),
      inject: [ConfigService],
    });

  if (customize !== undefined) {
    builder = customize(builder);
  }

  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter()
  );
  await app.init();
  const fastify = app.getHttpAdapter().getInstance();
  await fastify.ready();

  return {
    app,
    fastify,
    keys,
    repository,
    directoryClient,
    mintToken: (opts) =>
      mint_test_token(keys.privateKey, {
        issuer: TEST_ISSUER,
        audience: TEST_RESOURCE_URL,
        ...opts,
      }),
    logLines: () =>
      capturedLog.chunks
        .join('')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    close: () => app.close(),
  };
}
