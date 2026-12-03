// Compliant: a health controller pings through PrismaHealthCheck.
import { Injectable } from '@nestjs/common';

import { PrismaHealthCheck } from '@/prisma/prisma-health.check';

@Injectable()
export class HealthViaCheckController {
  constructor(private readonly database: PrismaHealthCheck) {}

  async ready(): Promise<boolean> {
    try {
      await this.database.ping();
      return true;
    } catch {
      return false;
    }
  }
}
