// Bypass 4: a repository written as a class expression.
import { Injectable } from '@nestjs/common';

import { PrismaHealthCheck } from '@/prisma/prisma-health.check';

export const WidgetsRepository = Injectable()(
  class {
    constructor(readonly check: PrismaHealthCheck) {}
  }
);
