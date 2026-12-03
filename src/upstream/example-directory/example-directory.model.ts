import { z } from 'zod';

/**
 * Response shape for the example upstream directory service used by
 * `upstream.lookup` (ADR-MCP-0001 § Non-Goals — the upstream client and its
 * contract belong to a future ADR; this is a template example, not a real
 * integration). A fake, documented-here contract — not a real public API —
 * so tests never touch the network (MCP Rules § Upstream APIs).
 */
export const DirectoryItemSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  description: z.string().max(2000),
});
export type DirectoryItem = z.infer<typeof DirectoryItemSchema>;

/** The upstream's own response envelope — validated before any field is
 * trusted (MCP Rules § Upstream APIs: "a response that fails validation is
 * an upstream error, not a crash"). */
export const DirectoryLookupResponseSchema = z.object({
  item: DirectoryItemSchema.nullable(),
});
export type DirectoryLookupResponse = z.infer<
  typeof DirectoryLookupResponseSchema
>;
