import type { PinoLogger } from 'nestjs-pino';

import type { PrismaService } from '@/prisma/prisma.service';

import { WidgetsRepository } from './widgets.repository';

const OWNER = 'user-1';
const CREATED_AT = new Date('2026-07-01T12:00:00.000Z');
const ROW = {
  id: 'w-1',
  name: 'gizmo',
  ownerKey: OWNER,
  createdAt: CREATED_AT,
};
const WIDGET = {
  id: 'w-1',
  name: 'gizmo',
  createdAt: '2026-07-01T12:00:00.000Z',
};

const prismaMock = {
  widget: {
    create: jest.fn(),
    findFirst: jest.fn(),
    deleteMany: jest.fn(),
    count: jest.fn(),
  },
};

function make_pino_logger(): {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
} {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makeRepository(
  pinoLogger: PinoLogger = make_pino_logger() as unknown as PinoLogger
): WidgetsRepository {
  return new WidgetsRepository(
    prismaMock as unknown as PrismaService,
    pinoLogger
  );
}

describe('WidgetsRepository', () => {
  it('creates a widget for the owner and maps the row to the domain shape (Date → ISO string, ownerKey dropped)', async () => {
    prismaMock.widget.create.mockResolvedValue(ROW);

    const widget = await makeRepository().create({ name: 'gizmo' }, OWNER);

    expect(prismaMock.widget.create).toHaveBeenCalledWith({
      data: { name: 'gizmo', ownerKey: OWNER },
    });
    expect(widget).toEqual(WIDGET);
    expect(widget).not.toHaveProperty('ownerKey');
  });

  it('finds a widget by id, scoped to the owner', async () => {
    prismaMock.widget.findFirst.mockResolvedValue(ROW);

    const widget = await makeRepository().find_by_id_for_owner('w-1', OWNER);

    expect(prismaMock.widget.findFirst).toHaveBeenCalledWith({
      where: { id: 'w-1', ownerKey: OWNER },
    });
    expect(widget).toEqual(WIDGET);
  });

  it('returns null when the widget does not exist', async () => {
    prismaMock.widget.findFirst.mockResolvedValue(null);

    await expect(
      makeRepository().find_by_id_for_owner('missing', OWNER)
    ).resolves.toBeNull();
  });

  it('returns null when the widget exists but belongs to a different owner', async () => {
    // The where clause itself carries the owner filter, so a cross-owner
    // lookup simply does not match at the query — same as a missing id.
    prismaMock.widget.findFirst.mockResolvedValue(null);

    await expect(
      makeRepository().find_by_id_for_owner('w-1', 'someone-else')
    ).resolves.toBeNull();
    expect(prismaMock.widget.findFirst).toHaveBeenCalledWith({
      where: { id: 'w-1', ownerKey: 'someone-else' },
    });
  });

  it('reports a successful delete scoped to the owner', async () => {
    prismaMock.widget.deleteMany.mockResolvedValue({ count: 1 });

    await expect(
      makeRepository().delete_by_id_for_owner('w-1', OWNER)
    ).resolves.toBe(true);
    expect(prismaMock.widget.deleteMany).toHaveBeenCalledWith({
      where: { id: 'w-1', ownerKey: OWNER },
    });
  });

  it('reports a no-op delete when nothing matched', async () => {
    prismaMock.widget.deleteMany.mockResolvedValue({ count: 0 });

    await expect(
      makeRepository().delete_by_id_for_owner('missing', OWNER)
    ).resolves.toBe(false);
  });

  it('counts widgets scoped to the owner', async () => {
    prismaMock.widget.count.mockResolvedValue(2);

    await expect(makeRepository().count_for_owner(OWNER)).resolves.toBe(2);
    expect(prismaMock.widget.count).toHaveBeenCalledWith({
      where: { ownerKey: OWNER },
    });
  });

  describe('db call logging [MCP-NFR-OBS-0003]', () => {
    it('logs one call.start/call.end pair with target db and operation widgets.find_by_id_for_owner', async () => {
      prismaMock.widget.findFirst.mockResolvedValue(ROW);
      const pinoLogger = make_pino_logger();

      await makeRepository(
        pinoLogger as unknown as PinoLogger
      ).find_by_id_for_owner('w-1', OWNER);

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
        attempt: 1,
      });
      expect(endFields).toMatchObject({
        target: 'db',
        operation: 'widgets.find_by_id_for_owner',
        outcome: 'ok',
      });
      expect(startFields['call_id']).toBe(endFields['call_id']);
      expect(typeof endFields['duration_ms']).toBe('number');
    });

    it('logs outcome error and rethrows when the underlying Prisma call fails', async () => {
      const dbError = new Error('connection lost');
      prismaMock.widget.count.mockRejectedValue(dbError);
      const pinoLogger = make_pino_logger();

      await expect(
        makeRepository(pinoLogger as unknown as PinoLogger).count_for_owner(
          OWNER
        )
      ).rejects.toBe(dbError);

      const [endFields, endEvent] = pinoLogger.error.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(endEvent).toBe('call.end');
      expect(endFields).toMatchObject({
        target: 'db',
        operation: 'widgets.count_for_owner',
        outcome: 'error',
        error_category: 'database_error',
      });
    });
  });
});
