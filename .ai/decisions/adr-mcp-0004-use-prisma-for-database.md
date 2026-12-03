# ADR-MCP-0004: Use Prisma for Database Access

**Date**: 2024-01
**Status**: Accepted

## Context

Need an ORM/database client that provides:
- Type safety
- Migration management
- Good developer experience
- Support for common databases

## Decision

Use Prisma as the database ORM.

## Consequences

**Positive:**
- Full type safety with generated types
- Schema-first approach with migrations
- Excellent TypeScript integration
- Prisma Studio for data exploration

**Negative:**
- Slight performance overhead vs raw SQL
- Some complex queries harder to express
- Generated client increases bundle size

## References

- `prisma/schema.prisma`: schema (models, datasource, generator)
- `prisma.config.ts`: Prisma 7 config (connection URL for migrate/introspect)
- `src/prisma/prisma.module.ts`, `src/prisma/prisma.service.ts`: global module and shared client (pg driver adapter)
- `standards/libraries/prisma.md`
- Carried from the earlier service template.

> **Note (Prisma 7):** the connection URL is no longer declared in `schema.prisma`. `prisma.config.ts` uses `DIRECT_DATABASE_URL` (falling back to `DATABASE_URL`) for migrate/introspect, and the runtime client connects via the `@prisma/adapter-pg` driver adapter configured from `DATABASE_URL` (the pooled connection). A transaction-mode pooler such as Supabase's does not support the prepared statements `prisma migrate` needs, which is why migrations use the direct connection.
