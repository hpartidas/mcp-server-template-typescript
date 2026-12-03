import { McpServerFactory } from '@/mcp/mcp-server.factory';
import type { ScopedRegistrar } from '@/mcp/scope-registration';

import { register_conformance_fixtures } from './conformance-fixtures';

/**
 * The production factory, with the conformance-suite fixtures registered
 * alongside the template's own tools (`widgets.get`, `widgets.delete`,
 * `upstream.lookup`, the `widgets://summary` resource and the
 * `widgets.explain` prompt). `super.register_primitives(registrar)`
 * registers the real production primitives first, exactly the seam
 * `McpServerFactory.register_primitives`'s own doc comment describes for
 * this ("a test harness's test-only fixtures or a test-only probe").
 * Everything else (`create`, the error hooks, the registrar, the seal and
 * the scope assertion) is the unmodified production code from
 * `McpServerFactory`.
 *
 * Used only by fixture-server.ts, via `Test.createTestingModule(...)
 * .overrideProvider(McpServerFactory).useClass(ConformanceMcpServerFactory)`,
 * a NestJS DI override, not a source change to anything under src/.
 */
export class ConformanceMcpServerFactory extends McpServerFactory {
  override register_primitives(registrar: ScopedRegistrar): void {
    super.register_primitives(registrar);
    register_conformance_fixtures(registrar);
  }
}
