import type { PinoLogger } from 'nestjs-pino';

import type { PrismaService } from '@/prisma/prisma.service';

import { BaseRepository, type DbClient } from './base.repository';

class ProbeRepository extends BaseRepository {
  run<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
    return this.logged_db_call('probe.run', fn);
  }
}

const PRISMA = { marker: 'the-client' } as unknown as PrismaService;

function make_repository(): {
  repository: ProbeRepository;
  info: jest.Mock;
} {
  const info = jest.fn();
  const repository = new ProbeRepository(PRISMA, {
    info,
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as PinoLogger);
  return { repository, info };
}

describe('BaseRepository [MCP-NFR-OBS-0003]', () => {
  it('hands the client to the callback inside one call.start/call.end pair', async () => {
    const { repository, info } = make_repository();

    const seen = await repository.run((client) => Promise.resolve(client));

    expect(seen).toBe(PRISMA);
    expect(info.mock.calls.map((c: unknown[]) => c[1])).toEqual([
      'call.start',
      'call.end',
    ]);
  });

  it('keeps the client, logger and config in ES private fields, unreachable by property name, cast or reflection', () => {
    const { repository } = make_repository();
    const loose = repository as unknown as Record<string, unknown>;

    // A TS `private` field would be an own property named `prisma`; an ES
    // private name is not a property at all.
    expect(Reflect.ownKeys(repository)).toEqual([]);
    expect(loose['prisma']).toBeUndefined();
    expect(Object.values(repository)).not.toContain(PRISMA);
    expect(JSON.stringify(repository)).toBe('{}');
  });
});
