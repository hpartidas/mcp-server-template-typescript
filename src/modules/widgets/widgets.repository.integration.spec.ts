import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { PinoLogger } from 'nestjs-pino';

import { build_pg_options, type PrismaService } from '@/prisma/prisma.service';

import { WidgetsRepository } from './widgets.repository';

/**
 * Runs against a REAL database (MCP Rules § Database / § Tests: repository
 * tests must not mock Prisma or PrismaService). Needs DATABASE_URL (and
 * migrations already applied) pointed at a running Postgres — see
 * docker-compose.yml's `db` service (supabase/postgres:17.6.1.165) or the CI
 * `test-integration` job. Run with `npm run test:integration`.
 *
 * Excluded from the default `npm test`/coverage run by jest.config.ts's
 * testPathIgnorePatterns (`*.integration.spec.ts$`); run via
 * jest.integration.config.ts.
 */
const DATABASE_URL = process.env['DATABASE_URL'];

const describeIfDb = DATABASE_URL !== undefined ? describe : describe.skip;

function make_pino_logger(): {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
} {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describeIfDb('WidgetsRepository (integration, real Postgres)', () => {
  let prisma: PrismaClient;
  let repository: WidgetsRepository;
  let pinoLogger: ReturnType<typeof make_pino_logger>;

  beforeAll(async () => {
    prisma = new PrismaClient({
      adapter: new PrismaPg(
        { connectionString: DATABASE_URL },
        // See src/prisma/prisma.service.ts's schema_from_url comment: the pg
        // driver adapter ignores `?schema=` unless told explicitly.
        build_pg_options(DATABASE_URL ?? '')
      ),
    });
    await prisma.$connect();
  });

  beforeEach(() => {
    pinoLogger = make_pino_logger();
    repository = new WidgetsRepository(
      prisma as unknown as PrismaService,
      pinoLogger as unknown as PinoLogger
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  afterEach(async () => {
    // deleteMany (ORM, schema-aware via pgOptions.schema) rather than a raw
    // query — a raw query is sent to Postgres verbatim, unqualified, and
    // would resolve against the session's default search_path (public),
    // not the configured schema (see schema_from_url in prisma.service.ts).
    await prisma.widget.deleteMany({});
  });

  it('creates a widget scoped to the owner and reads it back with the Date mapped to an ISO string', async () => {
    const created = await repository.create({ name: 'gizmo' }, 'owner-a');

    expect(created.name).toBe('gizmo');
    expect(created.createdAt).toEqual(expect.any(String));

    const found = await repository.find_by_id_for_owner(created.id, 'owner-a');
    expect(found).toEqual(created);
  });

  it('does not return a widget to a different owner (row-level caller isolation, at the SQL level)', async () => {
    const created = await repository.create({ name: 'gizmo' }, 'owner-a');

    await expect(
      repository.find_by_id_for_owner(created.id, 'owner-b')
    ).resolves.toBeNull();
  });

  it('does not delete a widget owned by a different caller', async () => {
    const created = await repository.create({ name: 'gizmo' }, 'owner-a');

    await expect(
      repository.delete_by_id_for_owner(created.id, 'owner-b')
    ).resolves.toBe(false);
    await expect(
      repository.find_by_id_for_owner(created.id, 'owner-a')
    ).resolves.not.toBeNull();
  });

  it('deletes a widget owned by the caller', async () => {
    const created = await repository.create({ name: 'gizmo' }, 'owner-a');

    await expect(
      repository.delete_by_id_for_owner(created.id, 'owner-a')
    ).resolves.toBe(true);
    await expect(
      repository.find_by_id_for_owner(created.id, 'owner-a')
    ).resolves.toBeNull();
  });

  it("counts only the caller's own widgets", async () => {
    await repository.create({ name: 'a' }, 'owner-a');
    await repository.create({ name: 'b' }, 'owner-a');
    await repository.create({ name: 'c' }, 'owner-b');

    await expect(repository.count_for_owner('owner-a')).resolves.toBe(2);
    await expect(repository.count_for_owner('owner-b')).resolves.toBe(1);
  });

  describe('db call logging against the real database [MCP-NFR-OBS-0003]', () => {
    it('logs one call.start/call.end pair with target db for a real repository call', async () => {
      await repository.create({ name: 'gizmo' }, 'owner-a');
      pinoLogger.info.mockClear();

      await repository.find_by_id_for_owner('does-not-exist', 'owner-a');

      expect(pinoLogger.info).toHaveBeenCalledTimes(2);
      const [startFields, startEvent] = pinoLogger.info.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      const [endFields, endEvent] = pinoLogger.info.mock.calls[1] as [
        Record<string, unknown>,
        string,
      ];
      expect(startEvent).toBe('call.start');
      expect(endEvent).toBe('call.end');
      expect(startFields).toMatchObject({
        target: 'db',
        operation: 'widgets.find_by_id_for_owner',
      });
      expect(endFields).toMatchObject({
        target: 'db',
        operation: 'widgets.find_by_id_for_owner',
        outcome: 'ok',
      });
      // Never SQL or parameters (MCP Rules § Database) — only the fixed
      // operation name and the domain fields the call logger itself adds.
      expect(JSON.stringify(startFields)).not.toContain('does-not-exist');
      expect(JSON.stringify(startFields).toLowerCase()).not.toContain('select');
    });

    it('logs outcome error at error level when a real database call fails', async () => {
      // A genuine database error, not a mocked one: a SEPARATE Prisma
      // client, connected then immediately disconnected, so the next query
      // against it fails against the real driver — never touches the
      // shared `prisma` connection the other tests in this file use. A
      // disconnected-then-reused client is not reliable here: the pg
      // driver adapter can reconnect lazily on the next query. Pointing at
      // a database that genuinely does not exist forces a real connection
      // failure every time.
      const brokenUrl = new URL(DATABASE_URL ?? '');
      brokenUrl.pathname = '/does-not-exist-db';
      const brokenPrisma = new PrismaClient({
        adapter: new PrismaPg(
          { connectionString: brokenUrl.toString() },
          build_pg_options(DATABASE_URL ?? '')
        ),
      });
      const brokenPinoLogger = make_pino_logger();
      const brokenRepository = new WidgetsRepository(
        brokenPrisma as unknown as PrismaService,
        brokenPinoLogger as unknown as PinoLogger
      );

      await expect(
        brokenRepository.find_by_id_for_owner('any-id', 'owner-a')
      ).rejects.toThrow();

      expect(brokenPinoLogger.error).toHaveBeenCalledTimes(1);
      const [endFields, endEvent] = brokenPinoLogger.error.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(endEvent).toBe('call.end');
      expect(endFields).toMatchObject({
        target: 'db',
        operation: 'widgets.find_by_id_for_owner',
        outcome: 'error',
        error_category: 'database_error',
      });
    });
  });
});
