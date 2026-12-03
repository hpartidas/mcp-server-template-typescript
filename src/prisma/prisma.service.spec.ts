import type { ConfigService } from '@/config/config.service';

import {
  build_pg_options,
  PrismaService,
  schema_from_url,
} from './prisma.service';

jest.mock('@prisma/client', () => ({
  PrismaClient: class {
    $connect = jest.fn().mockResolvedValue(undefined);
    $disconnect = jest.fn().mockResolvedValue(undefined);
  },
}));

jest.mock('@prisma/adapter-pg', () => ({
  PrismaPg: jest.fn(),
}));

const { PrismaPg }: { PrismaPg: jest.Mock } =
  jest.requireMock('@prisma/adapter-pg');

function makeService(
  databasePoolMax = 4,
  databaseUrl = 'postgresql://svc:pw@db:5432/svc',
  databaseStatementTimeoutMs = 30000
): PrismaService {
  const configService = {
    config: { databaseUrl, databasePoolMax, databaseStatementTimeoutMs },
  } as unknown as ConfigService;
  return new PrismaService(configService);
}

describe('PrismaService', () => {
  it('configures the pg driver adapter from DATABASE_URL with the configured pool size and statement timeout', () => {
    makeService();

    expect(PrismaPg).toHaveBeenCalledWith(
      {
        connectionString: 'postgresql://svc:pw@db:5432/svc',
        max: 4,
        statement_timeout: 30000,
      },
      {}
    );
  });

  // The pool size must come from config (DATABASE_POOL_MAX), not a
  // hardcoded constant — so each service seeded from this template can tune it
  // per env against the shared pooler ceiling. A hardcoded `max` fails here.
  it('sizes the pool from config.databasePoolMax, not a hardcoded value', () => {
    makeService(3);

    expect(PrismaPg).toHaveBeenCalledWith(
      expect.objectContaining({ max: 3 }),
      expect.anything()
    );
  });

  // ADR-MCP-0012: the pg driver adapter does not interpret `?schema=` on its
  // own (see schema_from_url's docstring) — it must be passed explicitly as
  // a second constructor argument, or every query silently targets `public`.
  it('passes ?schema=<name> from DATABASE_URL as the adapter schema option [MCP-FR-0009]', () => {
    makeService(
      4,
      'postgresql://svc:pw@db:5432/svc?schema=mcp_server_template_typescript'
    );

    expect(PrismaPg).toHaveBeenCalledWith(expect.anything(), {
      schema: 'mcp_server_template_typescript',
    });
  });

  describe('schema_from_url', () => {
    it('extracts the schema query param', () => {
      expect(
        schema_from_url('postgresql://svc:pw@db:5432/svc?schema=widgets')
      ).toBe('widgets');
    });

    it('returns undefined when the URL has no schema param', () => {
      expect(
        schema_from_url('postgresql://svc:pw@db:5432/svc')
      ).toBeUndefined();
    });

    it('returns undefined for an unparseable URL rather than throwing', () => {
      expect(schema_from_url('not-a-url')).toBeUndefined();
    });
  });

  describe('build_pg_options', () => {
    it('omits schema entirely (not schema: undefined) when the URL has none', () => {
      expect(build_pg_options('postgresql://svc:pw@db:5432/svc')).toEqual({});
    });

    it('includes schema when the URL carries one', () => {
      expect(
        build_pg_options('postgresql://svc:pw@db:5432/svc?schema=widgets')
      ).toEqual({ schema: 'widgets' });
    });
  });

  it('connects on module init', async () => {
    const service = makeService();

    await service.onModuleInit();

    expect(service.$connect).toHaveBeenCalledTimes(1);
  });

  it('disconnects on module destroy', async () => {
    const service = makeService();

    await service.onModuleDestroy();

    expect(service.$disconnect).toHaveBeenCalledTimes(1);
  });
});
