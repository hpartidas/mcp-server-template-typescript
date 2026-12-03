import { Injectable } from '@nestjs/common';

import { BaseRepository } from '@/common/observability/base.repository';

// Bypass 4: a subclass naming the ES private field.
@Injectable()
export class PrivateNameRepository extends BaseRepository {
  async count_all(): Promise<number> {
    return this.#prisma.widget.count();
  }
}
