// Bypass 4: a subclass taking its own PrismaService to query around
// logged_db_call.
import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { BaseRepository } from '@/common/observability/base.repository';
import { ConfigService } from '@/config/config.service';
import { PrismaService } from '@/prisma/prisma.service';

@Injectable()
export class OwnConstructorRepository extends BaseRepository {
  constructor(
    private readonly direct: PrismaService,
    pinoLogger: PinoLogger,
    config: ConfigService
  ) {
    super(direct, pinoLogger, config);
  }

  async count_all(): Promise<number> {
    return this.direct.widget.count();
  }
}
