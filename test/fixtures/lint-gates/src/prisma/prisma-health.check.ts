// Compliant: the unlogged readiness ping lives in src/prisma/ (a copy of the
// real src/prisma/prisma-health.check.ts).
import { Injectable } from '@nestjs/common';

import { PrismaService } from '@/prisma/prisma.service';

/** The database did not answer the readiness ping. Carries no driver
 * detail: the probe reports only up or down. */
export class DatabaseUnavailableError extends Error {
  constructor() {
    super('database did not answer the readiness ping');
    this.name = 'DatabaseUnavailableError';
  }
}

/**
 * The readiness probe's database ping, one of the known database calls not
 * wrapped in call.start/call.end logging (the others are PrismaService's
 * `$connect`/`$disconnect`; ADR-MCP-0011 MCP-NFR-OBS-0003 and Known
 * Residual Risks, CLAUDE.md § Database). Orchestrators
 * poll readiness every few seconds; a call-log pair per ping would flood
 * the call logs. It lives in src/prisma/, the directory that owns the
 * client, so the health controller never imports PrismaService
 * (ADR-MCP-0003 Amendment A1).
 *
 * The client is an ES private field, so a class that injects this check can
 * call `ping()` and nothing else: `check['prisma']` is a compile error and
 * `undefined` at runtime.
 */
@Injectable()
export class PrismaHealthCheck {
  readonly #prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.#prisma = prisma;
  }

  async ping(): Promise<void> {
    try {
      await this.#prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new DatabaseUnavailableError();
    }
  }
}
