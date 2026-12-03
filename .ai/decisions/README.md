# Architecture Decision Records

This directory contains Architecture Decision Records (ADRs) documenting significant technical decisions for the MCP server template. These are the founding decisions of the template; servers created from it inherit them and add their own server-specific ADRs on top.

## Index

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [ADR-MCP-0001](adr-mcp-0001-stateless-mcp-server-streamable-http.md) | Stateless MCP server on Streamable HTTP | Proposed | 2026-09 |
| [ADR-MCP-0002](adr-mcp-0002-use-nestjs-with-fastify.md) | Use NestJS with Fastify | Accepted | 2026-05 |
| [ADR-MCP-0003](adr-mcp-0003-nestjs-module-based-architecture.md) | NestJS Module-Based Architecture | Accepted | 2026-05 |
| [ADR-MCP-0004](adr-mcp-0004-use-prisma-for-database.md) | Use Prisma for Database Access | Accepted | 2024-01 |
| [ADR-MCP-0005](adr-mcp-0005-zod-for-runtime-validation.md) | Zod for Runtime Validation | Accepted | 2024-01 |
| [ADR-MCP-0006](adr-mcp-0006-strict-typescript-configuration.md) | Strict TypeScript Configuration | Accepted | 2024-01 |
| [ADR-MCP-0007](adr-mcp-0007-eslint-with-type-aware-rules.md) | ESLint with Type-Aware Rules | Accepted | 2024-01 |
| [ADR-MCP-0008](adr-mcp-0008-observability-and-rate-limiting.md) | Structured Logging and Rate Limiting (narrowed to rate limiting by Amendment A1) | Accepted | 2026-06 |
| [ADR-MCP-0009](adr-mcp-0009-stateless-jwt-resource-server.md) | Stateless JWT verification as an OAuth resource server | Proposed | 2026-09 |
| [ADR-MCP-0010](adr-mcp-0010-caller-identity-and-scopes.md) | Caller identity from the token and per-tool scopes | Proposed | 2026-09 |
| [ADR-MCP-0011](adr-mcp-0011-structured-logging-mcp.md) | Structured logging for MCP requests | Proposed | 2026-09 |
| [ADR-MCP-0012](adr-mcp-0012-supabase-postgres-schema-and-roles.md) | Supabase Postgres with a schema and two roles per server | Proposed | 2026-09 |
| [ADR-MCP-0013](adr-mcp-0013-mcp-threat-coverage-and-scanning.md) | MCP threat coverage and security scanning | Proposed | 2026-09 |

ADR-MCP-0001 is the MCP founding decision for this template (spec revision 2026-07-28, Streamable HTTP, statelessness, the tool contract). ADR-MCP-0002 to ADR-MCP-0007 are the chassis decisions carried from an earlier Express-based service template. ADR-MCP-0008 stays at its original number, narrowed to rate limiting only by Amendment A1; ADR-MCP-0011 (Structured logging for MCP requests) took over its logging half. Two service-template ADRs were dropped entirely rather than renumbered: Redis (ioredis) and the two service-to-service auth ADRs (the static API-key guard, and its superseding Supabase-JWKS design), this template's auth model is the generic OAuth 2.1 / JWKS resource server in ADR-MCP-0001 §Auth, ADR-MCP-0009 (authn) and ADR-MCP-0010 (authz), not a Supabase-specific scheme.

ADR IDs use this repo's own `ADR-MCP-NNNN` prefix, filed as `.ai/decisions/adr-mcp-NNNN-<slug>.md`.

## Creating a New ADR

1. Copy `template.md` to `adr-mcp-NNNN-title-with-dashes.md` (new ADRs add a `## Requirements` block; see ADR-MCP-0009 to ADR-MCP-0013 for the shape)
2. Fill in the sections
3. Add to the index table above
4. Submit via PR

## Statuses

- **Proposed** - Under discussion
- **Accepted** - Approved and in effect
- **Deprecated** - No longer recommended
- **Superseded** - Replaced by another ADR
