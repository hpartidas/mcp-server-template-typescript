import { z } from 'zod';

/**
 * The feature's single data-shape source (ADR-MCP-0003): Zod schemas and the
 * inferred domain/tool types. MCP tools register these schemas through the
 * ScopedRegistrar (`registrar.register_tool(name, { inputSchema,
 * outputSchema }, ...)`, ADR-MCP-0010 A1), which forwards them to the SDK
 * unchanged. There is no DTO layer, because tools are not NestJS-routed HTTP
 * controllers (ADR-MCP-0001).
 */

/** Strict input schema shared by every tool that addresses one widget by id.
 * No identity field — the caller comes from the verified token only (MCP
 * Rules § Auth). */
export const WidgetIdInputSchema = z.object({
  id: z.uuid(),
});
export type WidgetIdInput = z.infer<typeof WidgetIdInputSchema>;

/** The public widget shape returned to callers — never includes `ownerKey`
 * (internal scoping column, not caller-facing data). */
export const WidgetSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(100),
  createdAt: z.iso.datetime(),
});
export type Widget = z.infer<typeof WidgetSchema>;

/** Repository-level create input. `name` only — `ownerKey` is threaded
 * separately by every repository method so a caller-supplied argument can
 * never widen scope to another owner. */
export const CreateWidgetSchema = z.object({
  name: z.string().min(1).max(100),
});
export type CreateWidgetInput = z.infer<typeof CreateWidgetSchema>;
