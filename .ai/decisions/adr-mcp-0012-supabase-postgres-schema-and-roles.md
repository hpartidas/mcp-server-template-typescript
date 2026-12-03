---
title: Supabase Postgres with a schema and two roles per server
status: Proposed
type: decision
date: 2026-09
domain: persistence
owners:
  - hpartidas
---

# ADR-MCP-0012 [Persistence]: Supabase Postgres with a schema and two roles per server

## Context

ADR-MCP-0004, carried from the service template, chooses Prisma for database access. It does not choose a provider, a connection model or database roles. Servers made from this template will run on Supabase, where several services share one Postgres project per environment.

Supabase is Postgres with differences that matter to a server. Connections at runtime go through a pooler, while migrations need a direct connection. The project has built-in roles (`anon`, `authenticated`, `service_role`), and the Data API exposes configured schemas over HTTP to those roles. Extensions live in the `extensions` schema. A service that uses the default `postgres` role and the `public` schema can read and change every other service's data, and its tables may be reachable through the Data API.

This model has been run in production before. Custom roles log in through the pooler as `role.projectref`, and creating objects as that role works; `CREATE SCHEMA ... AUTHORIZATION` does not work on managed Supabase. A migration that referenced `extensions.vector` before an admin created the extension blocked every later deploy. A fixed connection pool default once exhausted a shared database and, elsewhere, starved a dedicated one.

The template's tests mock Prisma everywhere, so none of this is tested.

## Decision

Each server made from the template stores its data in its own schema on Supabase Postgres, owned by a `<service>_owner` role that runs migrations over a direct connection, and used at runtime by a `<service>_app` role over the pooler with data privileges only.

Config holds two URLs. `DATABASE_URL` is the pooled connection for `<service>_app`, with `?schema=<service>`. `DIRECT_DATABASE_URL` is the direct connection for `<service>_owner`, used only by `prisma migrate deploy` through `prisma.config.ts`. The running server never receives the owner credentials.

An admin bootstrap script (`prisma/bootstrap.sql`, run once per environment by a person with admin rights) creates the schema, the two roles, the grants and any extensions the migrations need. `<service>_app` gets `USAGE` on the schema and `SELECT`, `INSERT`, `UPDATE`, `DELETE` on its tables and sequences, including default privileges for future tables. `PUBLIC`, `anon` and `authenticated` get nothing on the schema. The schema is not added to the Data API's exposed schemas.

`DATABASE_POOL_MAX` and `DATABASE_STATEMENT_TIMEOUT_MS` come from config. In production, config validation fails if either is missing, so no deployment runs on a default sized for another database.

Repository tests run against Supabase's Postgres image, which carries the same built-in roles and extensions schema as the managed service. CI starts it as a service container, runs the bootstrap script, applies all migrations from an empty database as the owner role, and runs the tests as the app role. Services and tools may use mocked repositories; repository tests do not mock Prisma.

## Requirements

```yaml
functional_requirements:
  - id: MCP-FR-0009
    title: Separate runtime and migration connections
    rationale: Migrations need a direct session connection and DDL rights that the running server must not have.
    statement: The server MUST connect at runtime with DATABASE_URL as the app role, and migrations MUST run with DIRECT_DATABASE_URL as the owner role.
    acceptance:
      - prisma.config.ts reads DIRECT_DATABASE_URL for migrate and the runtime client reads DATABASE_URL.
      - The server starts without DIRECT_DATABASE_URL set.
    status: proposed

  - id: MCP-FR-0010
    title: Migrations apply from an empty database
    rationale: A migration that only works on a database with history breaks the next new environment.
    statement: CI MUST run the bootstrap script and every migration from an empty Supabase Postgres database on each pull request.
    acceptance:
      - The CI database job fails if any migration fails from empty.
    status: proposed

non_functional_requirements:
  - id: MCP-NFR-SEC-0011
    kind: nfr
    category: security
    title: Least-privilege database roles
    rationale: The running server and Supabase's public roles must not be able to change the schema or reach another service's data.
    statement: The app role MUST NOT have DDL rights or access outside its schema, and PUBLIC, anon and authenticated MUST have no privileges on the server's schema.
    failure_modes:
      - threat: A SQL injection or bug in the server drops or alters tables
        invalidation: As the app role on the test database, run CREATE TABLE and DROP TABLE in the schema; both must fail with a permission error.
        verified_by: integration-test
      - threat: The schema is readable by anon or authenticated through the Data API
        invalidation: Query has_schema_privilege and has_table_privilege for anon and authenticated on the schema's tables; all must be false.
        verified_by: integration-test
      - threat: The app role reads another service's schema
        invalidation: Create a second schema owned by another role; a SELECT on it as the app role must fail.
        verified_by: integration-test
    acceptance:
      - The three checks above pass on the CI test database after bootstrap and migrations.
    requires_verification: [integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [persistence]
    status: proposed
    scope: repo
    local_only: true
    justification: Shared Supabase projects make schema isolation a per-service duty.

  - id: MCP-NFR-AVAIL-0002
    kind: nfr
    category: availability
    title: Pool size and statement timeout set per environment
    rationale: A default pool size fails both ways on shared and dedicated databases, and a query without a timeout holds a connection forever.
    statement: In production, config validation MUST fail when DATABASE_POOL_MAX or DATABASE_STATEMENT_TIMEOUT_MS is missing, and the Prisma client MUST apply both.
    failure_modes:
      - threat: A deployment runs with a default pool sized for another database and exhausts the shared connection limit
        invalidation: Start with NODE_ENV=production and no DATABASE_POOL_MAX; startup must fail with a config error.
        verified_by: unit-test
      - threat: A slow query holds a pooled connection indefinitely
        invalidation: Run SELECT pg_sleep beyond the configured timeout through the repository on the test database; it must fail with a timeout error.
        verified_by: integration-test
    acceptance:
      - Production config without either value fails validation.
      - A query over the timeout is cancelled.
    requires_verification: [unit-test, integration-test]
    applies_to:
      kinds: [backend-service]
      capabilities: [persistence]
    status: proposed
    scope: repo
    local_only: true
    justification: Lesson from pooled-resource defaults in earlier services.
```

## Failure Modes Prevented

The authoritative threats are the `failure_modes` entries in Requirements.

| Threat | Mechanism | How a reviewer could try to invalidate |
|---|---|---|
| Server bug or injection changes the schema | MCP-NFR-SEC-0011 | Run DDL as the app role |
| Schema exposed to anon or authenticated | MCP-NFR-SEC-0011 | Check privileges for those roles |
| Pool exhaustion or unbounded queries | MCP-NFR-AVAIL-0002 | Start production config without the values; run a slow query |

## Verification Plan

The CI database job runs the bootstrap, all migrations from empty, and the tagged repository and privilege tests against Supabase's Postgres image.

## Non-Goals

- This ADR does NOT replace Prisma. ADR-MCP-0004 stands.
- This ADR does NOT add row level security. Caller isolation is enforced in queries (ADR-MCP-0010); RLS needs per-transaction subject settings that a pooled Prisma client does not support cleanly, and a future ADR can add it.
- This ADR does NOT use Supabase Auth, Storage, Realtime or the Data API. The server uses Postgres only.
- This ADR does NOT decide backups or point-in-time recovery. Those are project settings on Supabase.
- This ADR does NOT run migrations automatically on deploy. When and how `migrate deploy` runs is a deployment choice.

## Trust Boundaries

| Boundary | What crosses | Validation | Attacker-on-left cannot... |
|---|---|---|---|
| Server ↔ Postgres (runtime) | SQL as `<service>_app` over the pooler | Grants limited to data privileges in one schema | Change the schema or read other schemas |
| Migration job ↔ Postgres | DDL as `<service>_owner` over a direct connection | Owner credentials exist only in the migration environment | Run DDL from the server process |
| Supabase Data API ↔ schema | HTTP requests as `anon` or `authenticated` | Schema not exposed; no grants to those roles | Read or write server tables over HTTP |

## Known Residual Risks

- An admin with the `postgres` role can bypass everything. Accepted: that role is for bootstrap only. Compensating control: none in this template.
- The test image may lag the managed service's Postgres version or settings. Compensating control: pin the image tag and update it with the managed project's version.
- A leaked `DATABASE_URL` gives full data access to the server's schema. Compensating control: secrets per environment and caller isolation in queries do not help here; rotation is manual.

## Rollback Plan

Schema changes follow Prisma migrations, which are forward-only. A bad migration is fixed with a new migration, not a revert. The bootstrap script is idempotent and can run again. Moving a server back to the `postgres` role is not a supported rollback.

## Consequences

**Positive:**
- A server cannot damage its own schema or read another service's data, even with a SQL bug.
- Migrations are tested from empty on every PR against the provider's own image.

**Negative:**
- Each environment needs a manual bootstrap by an admin before the first deploy (accepted; documented in README).
- CI gets slower by the time to start the database container (accepted).

**Neutral:**
- Tests are split into mocked service tests and real-database repository tests.

## Alternatives Considered

### Default `postgres` role and the `public` schema

The managed option as Supabase presents it by default, with no bootstrap step. Rejected because the role has full rights on the whole project and `public` is exposed through the Data API by default. The vendor guarantee forfeited by not using it is none of substance; the default is convenience, not a security feature.

### Plain `postgres:16` in CI

Faster to start and familiar. Rejected because it lacks Supabase's built-in roles and `extensions` schema, so the privilege tests for `anon` and `authenticated` could not run, and extension migrations would differ from production.

### The full Supabase local stack (`supabase start`)

Closest to production. Rejected for CI because it starts Auth, Storage, Realtime and the gateway, which the server does not use, and adds minutes to each run. The Postgres image alone covers what the server touches.

## Open Questions

- Q: Which Supabase Postgres image tag matches the managed projects' version? Owner: @hpartidas. Resolve by: the build that adds the CI database job.
- Q: Does Prisma 7 with `@prisma/adapter-pg` need extra settings for Supavisor transaction mode (prepared statements)? Owner: @hpartidas. Resolve by: the first deployment to a Supabase project.
- Q: Should migrations run as a separate CI or deploy step, and who holds the owner credentials? Owner: @hpartidas. Resolve by: the first server made from the template.

## References

- [ADR-MCP-0004: Use Prisma for database access](./adr-mcp-0004-use-prisma-for-database.md)
- [ADR-MCP-0010: Caller identity and scopes](./adr-mcp-0010-caller-identity-and-scopes.md)
- [Supabase: connecting to Postgres](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Supabase: Data API exposed schemas](https://supabase.com/docs/guides/api/using-custom-schemas)
- [Prisma: configuring a direct URL for migrations](https://www.prisma.io/docs/orm/overview/databases/supabase)

## Adversarial Review

### Drafting-time review (2026-09-29), author-played, with known limitations

- **DBA**: Do default privileges cover tables created by later migrations? The bootstrap sets `ALTER DEFAULT PRIVILEGES FOR ROLE <service>_owner`, and the privilege test runs after all migrations. Status: AUTHOR-CLAIMED
- **SR**: Can anon reach the tables? No grants and the schema is not exposed; both are tested. Status: AUTHOR-CLAIMED
- **AIE**: The DDL test fails if the app role is ever granted ownership. Status: PENDING-VERIFICATION

### PR review

- Not started.
