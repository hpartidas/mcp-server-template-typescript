import { Module } from '@nestjs/common';

import { WidgetsRepository } from './widgets.repository';
import { WidgetsService } from './widgets.service';

/**
 * Example feature module — the normative reference for the per-feature
 * convention (ADR-MCP-0003): module + service + repository + model, colocated
 * under src/modules/<feature>/. No controllers — this template exposes no
 * REST surface; the feature's MCP tools (src/mcp/tools/widgets/) inject
 * {@link WidgetsService} the same way a controller would (ADR-MCP-0001). Copy
 * this shape for real features; delete the module (and the Widget Prisma
 * model) once the server has its own.
 */
@Module({
  providers: [WidgetsService, WidgetsRepository],
  exports: [WidgetsService],
})
export class WidgetsModule {}
