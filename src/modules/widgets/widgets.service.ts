import { Injectable } from '@nestjs/common';

import { NotFoundError } from '@/common/exceptions';

import type { CreateWidgetInput, Widget } from './widgets.model';
import { WidgetsRepository } from './widgets.repository';

/**
 * Business logic for the feature (ADR-MCP-0003). Talks to the repository ONLY —
 * never to PrismaService directly. Throws domain errors (`NotFoundError`,
 * ...); MCP tools catch these and map them to a safe `isError` tool result
 * (never a stack trace or SQL detail — MCP Rules § Tools).
 *
 * `owner_key` is always the verified caller's owner key
 * (`<principal_kind>:<subject>`, ADR-MCP-0010 A1, read from the auth context in
 * the tool handler) — never a tool argument.
 */
@Injectable()
export class WidgetsService {
  constructor(private readonly repository: WidgetsRepository) {}

  /** Not exposed as a tool in this template; used to seed data for tests and
   * for services that add a `widgets.create` tool of their own. */
  async create_widget(
    input: CreateWidgetInput,
    owner_key: string
  ): Promise<Widget> {
    return this.repository.create(input, owner_key);
  }

  async get_widget(id: string, owner_key: string): Promise<Widget> {
    const widget = await this.repository.find_by_id_for_owner(id, owner_key);
    if (widget === null) {
      throw new NotFoundError('Widget', id);
    }
    return widget;
  }

  async delete_widget(id: string, owner_key: string): Promise<void> {
    const deleted = await this.repository.delete_by_id_for_owner(id, owner_key);
    if (!deleted) {
      throw new NotFoundError('Widget', id);
    }
  }

  async count_widgets(owner_key: string): Promise<number> {
    return this.repository.count_for_owner(owner_key);
  }
}
