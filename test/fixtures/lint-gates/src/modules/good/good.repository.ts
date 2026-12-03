import { Injectable } from '@nestjs/common';

import { BaseRepository } from '@/common/observability/base.repository';

/** Compliant: no constructor, every query inside logged_db_call. */
@Injectable()
export class GoodRepository extends BaseRepository {
  async count_for_owner(owner_key: string): Promise<number> {
    return this.logged_db_call('good.count_for_owner', (db) =>
      db.widget.count({ where: { ownerKey: owner_key } })
    );
  }
}
