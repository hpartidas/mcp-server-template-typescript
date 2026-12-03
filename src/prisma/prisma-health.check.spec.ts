import type { PrismaService } from './prisma.service';
import {
  DatabaseUnavailableError,
  PrismaHealthCheck,
} from './prisma-health.check';

function make_check(queryRaw: jest.Mock): PrismaHealthCheck {
  return new PrismaHealthCheck({
    $queryRaw: queryRaw,
  } as unknown as PrismaService);
}

describe('PrismaHealthCheck', () => {
  it('keeps the client in an ES private field, unreachable by property name or reflection', () => {
    const client = { $queryRaw: jest.fn() };
    const check = new PrismaHealthCheck(client as unknown as PrismaService);
    const loose = check as unknown as Record<string, unknown>;

    expect(Reflect.ownKeys(check)).toEqual([]);
    expect(loose['prisma']).toBeUndefined();
    expect(Object.values(check)).not.toContain(client);
  });

  it('resolves when SELECT 1 answers', async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ result: 1 }]);

    await expect(make_check(queryRaw).ping()).resolves.toBeUndefined();
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('throws DatabaseUnavailableError, without the driver message, when the ping fails', async () => {
    const queryRaw = jest
      .fn()
      .mockRejectedValue(new Error('planted-driver-detail'));

    const ping = make_check(queryRaw).ping();

    await expect(ping).rejects.toBeInstanceOf(DatabaseUnavailableError);
    await expect(ping).rejects.not.toThrow('planted-driver-detail');
  });
});
