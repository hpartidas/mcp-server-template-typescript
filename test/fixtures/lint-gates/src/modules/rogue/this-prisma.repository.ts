import { Injectable } from '@nestjs/common';

import { BaseRepository } from '@/common/observability/base.repository';

// Bypass 4: a BaseRepository subclass querying this.prisma directly.
@Injectable()
export class ThisPrismaRepository extends BaseRepository {
  async count_all(): Promise<number> {
    return this.prisma.widget.count();
  }
}
