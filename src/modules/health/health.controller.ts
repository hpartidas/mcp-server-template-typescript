import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { type FastifyReply } from 'fastify';

import { PrismaHealthCheck } from '@/prisma/prisma-health.check';

interface LivenessStatus {
  status: 'ok';
  timestamp: string;
}

interface DependencyStatus {
  status: 'up' | 'down';
}

interface ReadinessStatus {
  status: 'ready' | 'not_ready';
  timestamp: string;
  checks: {
    database: DependencyStatus;
  };
}

// Health probes must not be rate-limited — orchestrators poll them frequently.
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private readonly database: PrismaHealthCheck) {}

  /**
   * Liveness: the process is up. Intentionally has NO external dependencies —
   * it must never fail because a downstream is down, or orchestrators will kill
   * an otherwise-healthy process.
   */
  @Get()
  check(): LivenessStatus {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Readiness: safe to receive traffic. Verifies critical dependencies and
   * returns 503 if any is down. Projects must extend `checks` with every hard
   * dependency they add (additional datastores, upstream services this
   * server cannot function without).
   */
  @Get('ready')
  async ready(
    @Res({ passthrough: true }) reply: FastifyReply
  ): Promise<ReadinessStatus> {
    const database = await this.pingDatabase();

    const isReady = database.status === 'up';
    void reply.status(isReady ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);

    return {
      status: isReady ? 'ready' : 'not_ready',
      timestamp: new Date().toISOString(),
      checks: { database },
    };
  }

  /** The ping itself lives in PrismaHealthCheck (src/prisma/), the one
   * unlogged database call; see its doc comment. */
  private async pingDatabase(): Promise<DependencyStatus> {
    try {
      await this.database.ping();
      return { status: 'up' };
    } catch {
      return { status: 'down' };
    }
  }
}
