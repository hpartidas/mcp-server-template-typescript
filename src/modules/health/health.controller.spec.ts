import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';

import { PrismaHealthCheck } from '@/prisma/prisma-health.check';
import { PrismaService } from '@/prisma/prisma.service';

import { HealthController } from './health.controller';

interface ReadinessResponseBody {
  status: string;
  timestamp: string;
  checks: {
    database: { status: string };
  };
}

const prismaMock = { $queryRaw: jest.fn() };

describe('HealthController', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      // The real PrismaHealthCheck over a mocked client, so the controller
      // is tested through the same ping the app runs.
      providers: [
        PrismaHealthCheck,
        { provide: PrismaService, useValue: prismaMock },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter()
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  beforeEach(() => {
    // Default: all dependencies healthy.
    prismaMock.$queryRaw.mockResolvedValue([{ result: 1 }]);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /health (liveness)', () => {
    it('returns ok without touching dependencies', async () => {
      const response = await app.inject({ method: 'GET', url: '/health' });
      const body = response.json<{ status: string; timestamp: string }>();

      expect(response.statusCode).toBe(200);
      expect(body.status).toBe('ok');
      expect(body.timestamp).toBeDefined();
      expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('GET /health/ready (readiness)', () => {
    it('returns 200 ready when the database is up', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/health/ready',
      });
      const body = response.json<ReadinessResponseBody>();

      expect(response.statusCode).toBe(200);
      expect(body.status).toBe('ready');
      expect(body.checks.database.status).toBe('up');
    });

    it('returns 503 not_ready when the database is down', async () => {
      prismaMock.$queryRaw.mockRejectedValueOnce(new Error('db down'));

      const response = await app.inject({
        method: 'GET',
        url: '/health/ready',
      });
      const body = response.json<ReadinessResponseBody>();

      expect(response.statusCode).toBe(503);
      expect(body.status).toBe('not_ready');
      expect(body.checks.database.status).toBe('down');
    });
  });
});
