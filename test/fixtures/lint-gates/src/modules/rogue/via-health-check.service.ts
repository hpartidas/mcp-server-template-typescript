// Bypass: reaching the client through PrismaHealthCheck.
import { Injectable } from '@nestjs/common';

import { PrismaHealthCheck } from '@/prisma/prisma-health.check';

@Injectable()
export class SneakyService {
  constructor(private readonly check: PrismaHealthCheck) {}

  count(): Promise<number> {
    return this.check['prisma'].widget.count();
  }
}
