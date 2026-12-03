import type {
  CreateWidgetInput,
  Widget,
} from '@/modules/widgets/widgets.model';

interface Row extends Widget {
  ownerKey: string;
}

/**
 * An in-memory double for WidgetsRepository, scoped exactly like the real
 * one (every read/write filters by id AND ownerKey together) — so tests
 * exercise the SAME caller-isolation shape the real Prisma queries enforce,
 * without a database. The repository's own real-database behavior is
 * covered separately by widgets.repository.integration.spec.ts.
 */
export class FakeWidgetsRepository {
  private rows = new Map<string, Row>();
  private nextId = 1;

  create(input: CreateWidgetInput, owner_key: string): Promise<Widget> {
    const id = `w-${this.nextId++}`;
    const row: Row = {
      id,
      name: input.name,
      ownerKey: owner_key,
      createdAt: new Date().toISOString(),
    };
    this.rows.set(id, row);
    return Promise.resolve(to_widget(row));
  }

  find_by_id_for_owner(id: string, owner_key: string): Promise<Widget | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row?.ownerKey === owner_key ? to_widget(row) : null);
  }

  delete_by_id_for_owner(id: string, owner_key: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (row?.ownerKey !== owner_key) return Promise.resolve(false);
    this.rows.delete(id);
    return Promise.resolve(true);
  }

  count_for_owner(owner_key: string): Promise<number> {
    let count = 0;
    for (const row of this.rows.values()) {
      if (row.ownerKey === owner_key) count += 1;
    }
    return Promise.resolve(count);
  }

  /** Test-only seam: seed a row directly without going through `create`. */
  seed(id: string, name: string, owner_key: string): void {
    this.rows.set(id, {
      id,
      name,
      ownerKey: owner_key,
      createdAt: new Date().toISOString(),
    });
  }
}

function to_widget(row: Row): Widget {
  return { id: row.id, name: row.name, createdAt: row.createdAt };
}
