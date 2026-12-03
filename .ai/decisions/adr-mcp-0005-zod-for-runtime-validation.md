# ADR-MCP-0005: Zod for Runtime Validation

**Date**: 2024-01
**Status**: Accepted (NestJS integration added 2026-05; MCP integration added 2026-09, see Amendment)

## Context

Need runtime validation because:
- TypeScript types are erased at runtime
- Tool and resource inputs need validation
- Environment variables need validation
- External input needs sanitization

## Decision

Use Zod for all runtime validation and type inference.

## Amendment (2026-09, this template)

This template has no REST surface (ADR-0001), so the original NestJS integration (`nestjs-zod`, `createZodDto` DTOs, a global `ZodValidationPipe`) does not apply here and is not a dependency of this repo. Zod schemas are instead passed directly as a tool's `inputSchema`/`outputSchema` (or a resource's/prompt's equivalent) through `ScopedRegistrar` (`register_tool`, `register_resource`, `register_resource_template`, `register_prompt` in `src/mcp/scope-registration.ts`), which forwards them unchanged to the SDK's `registerTool`/`registerResource`/`registerPrompt` (amended 2026-09 by ADR-MCP-0010 A1, which bans calling those directly); the MCP SDK derives the advertised JSON Schema, validates arguments before the handler runs, and infers the handler's argument types from that one schema, the same single-source-of-truth property the original decision was made for. `ConfigService` still validates environment variables with a plain Zod schema (`configSchema.safeParse`), unchanged from the original decision.

## Consequences

**Positive:**
- Single source of truth for types and validation
- Excellent TypeScript integration with `z.infer`
- Rich validation API
- Good error messages
- Schemas compose, transform, and share between layers (MCP tools, config, domain)

**Negative:**
- Another dependency to learn
- Some overlap with TypeScript types

## References

- `src/config/config.schema.ts` - Environment validation example
- `src/modules/widgets/widgets.model.ts` - Domain Zod schemas consumed by both the tool files and the repository
- `src/mcp/tools/widgets/widgets-get.tool.ts` - `inputSchema`/`outputSchema` passed to `registrar.register_tool`, which forwards them to the SDK unchanged
- `standards/libraries/zod.md`
- Carried from the earlier service template.
