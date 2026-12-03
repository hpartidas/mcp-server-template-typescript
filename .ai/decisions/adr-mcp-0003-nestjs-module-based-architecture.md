# ADR-MCP-0003: NestJS Module-Based Architecture

**Date**: 2026-05
**Status**: Accepted

## Amendments

- **2026-06**, Two refinements to the original decision (layering discipline unchanged):
  1. **Feature modules live under `src/modules/`** (e.g. `src/modules/health/`) rather than directly under `src/`. This keeps feature modules grouped and visually distinct from root-level cross-cutting infrastructure (`common/`, `config/`, `app.module.ts`, `main.ts`), which stay at `src/`.
  2. **`model` replaces the `dto/` folder.** Each feature owns a single `<feature>.model.ts` that holds the feature's data-shape concept in one place: its Zod schema(s), the `createZodDto` DTO class(es) derived from them, and the inferred domain type. There is one data-shape concept per feature, not a separate `dto/` directory.
- **2026-09 (this template)**: this template exposes no REST surface (ADR-0001). `src/mcp/` replaces the Controller layer for the MCP endpoint itself: `src/mcp/tools/<domain>/<domain>-<verb>.tool.ts` is one tool per file, `src/mcp/resources/` and `src/mcp/prompts/` follow the same one-primitive-per-file convention, and each still calls a feature's Service, never its Repository, directly (see `src/mcp/tools/widgets/widgets-get.tool.ts` calling `WidgetsService`). Feature modules (`src/modules/<feature>/`) keep the Service → Repository → Model layers unchanged; only Controller and `dto/`-via-`createZodDto` drop, since MCP tools validate via a Zod `inputSchema`/`outputSchema` passed straight to the SDK, not a NestJS pipe. `redis/` (ADR-0007 in the source template) is removed; there is no equivalent cross-cutting module in this template.

- **2026-09-30, Amendment A1 (readiness ping)**: `PrismaService` has one consumer outside the repositories, `PrismaHealthCheck` (`src/prisma/prisma-health.check.ts`). The readiness probe needs a database ping, and the probe's controller may not import `PrismaService` (rule 3). The ping cannot go through a repository either: every repository query is wrapped in call.start/call.end logging (ADR-MCP-0011 Amendment A1), and orchestrators poll readiness every few seconds, so one pair per ping would flood the call logs. `PrismaHealthCheck` lives in `src/prisma/`, the module that already owns the client, and holds the client in an ES private field so that a class injecting it can call `ping()` and nothing else. Its ping logs no call lines; ADR-MCP-0011 lists it, with the other known unlogged calls, by file. `eslint.config.mjs` blocks the listed forms of reaching `PrismaService` elsewhere: importing it outside `src/prisma/prisma.service.ts`, `prisma.module.ts`, `prisma-health.check.ts` and `BaseRepository`, importing `src/prisma/` by index or barrel, and re-exporting it (the `CALL_LOGGING_BANS` list; a form not on it is caught in review). Restatements amended in this ADR: the Layer responsibilities paragraph, Composition rule 3 and the directory tree below. Outside it: CLAUDE.md § Database, README (Architecture), `.ai/standards/typescript/architecture.md` (rule 3 and Repository Pattern guidelines) and ADR-MCP-0011 (MCP-NFR-OBS-0003, Known Residual Risks). Sweep: `grep -rn -i -E "injected only into|only repositories|repositories only|ALL data access|owns ALL Prisma|is injected into|never import .PrismaService|never inject .PrismaService" .ai CLAUDE.md README.md`.

## Context

The earlier Express-based service template (this template's ancestor) used horizontal layering: `src/controllers/`, `src/services/`, `src/repositories/`. That works for a single-domain app but breaks down as features multiply, related files end up scattered across three folders, and changes to one feature touch all three layers in distant directories.

With NestJS ([ADR-0002](./0002-use-nestjs-with-fastify.md)), modules become the primary unit of composition. We need an architectural convention that:
- Keeps the Controller → Service → Repository discipline (it's still right)
- Colocates files for a feature so a change touches one folder
- Maps cleanly to NestJS modules, providers, and DI scope
- Leaves room for cross-cutting concerns (config, exceptions, guards, pipes) outside feature modules

## Decision

Adopt **vertical, module-based architecture** where each feature lives in its own folder under `src/`, paired with a NestJS module that wires its controllers and providers.

```
src/
├── main.ts                        Bootstrap (Fastify adapter, global filters/pipes)
├── app.module.ts                  Root module — imports feature modules
├── common/                        Cross-cutting concerns (not a feature module)
│   ├── exceptions/                AppError hierarchy
│   ├── filters/                   Global exception filter
│   ├── pipes/                     Custom pipes (if any beyond ZodValidationPipe)
│   ├── guards/                    Cross-cutting auth/role guards
│   └── interceptors/              Logging, timing, transformation
├── config/                        Global ConfigService + Zod schema
│   ├── config.module.ts
│   ├── config.service.ts
│   └── config.schema.ts
├── prisma/                        Global Prisma module — shared client (ADR-0004)
│   ├── prisma.module.ts
│   ├── prisma.service.ts
│   └── prisma-health.check.ts     Readiness ping, logged by no call lines (Amendment A1)
├── mcp/                           The MCP endpoint itself (ADR-0001) — tools/resources/prompts
│   ├── tools/<domain>/<domain>-<verb>.tool.ts
│   ├── resources/, prompts/
│   └── auth/                      Bearer verification, Protected Resource Metadata
└── modules/                       All feature modules live here
    └── <feature>/                 One folder per feature/bounded context
        ├── <feature>.module.ts        Wires the controllers + providers
        ├── <feature>.controller.ts    HTTP boundary (routes, DTOs, response shapes)
        ├── <feature>.controller.spec.ts
        ├── <feature>.service.ts       Business logic, orchestration, transactions
        ├── <feature>.service.spec.ts
        ├── <feature>.repository.ts    Data access (Prisma queries)
        └── <feature>.model.ts         Zod schema + createZodDto DTO class + inferred domain type
```

### Layer responsibilities

- **Controller** (health and the well-known routes only, in this template), HTTP concerns: route declaration via decorators, response shape. No business logic. No direct DB access. The MCP endpoint has no controller (ADR-0001): a tool/resource/prompt file plays the equivalent role, validated by its Zod `inputSchema` at the SDK boundary instead of a NestJS pipe.
- **Service**, Business logic, orchestration, transactions. Calls repositories. No HTTP types (`Request`, `Response`, `FastifyReply`) leak in.
- **Repository**, Data access only. Wraps Prisma. Returns domain types, not Prisma types where they leak implementation.
- **Model**, The feature's single data-shape source: Zod schema(s), the `createZodDto` DTO class(es) derived from them, and the inferred domain type (`z.infer`). Controllers import the DTO class for validation; services and repositories import the domain type. Replaces the former `dto/` folder.

Dependencies flow downward only (Controller → Service → Repository → domain types); a lower layer never imports an upper one, and each layer is independently testable by mocking the layer below it. Services never inject `PrismaService` directly, all data access goes through the feature's repository. The one exception is the readiness ping, which goes through `PrismaHealthCheck` in `src/prisma/` (Amendment A1).

### Composition rules

1. **A controller calls services, never repositories directly.**
2. **A service calls repositories or other services, never controllers.**
3. **A repository owns ALL Prisma access for its feature.** `PrismaService` is injected only into repositories (through `BaseRepository`) and into `PrismaHealthCheck` (Amendment A1); a service or controller importing `PrismaService` is a review-blocking violation, and `eslint.config.mjs` fails the listed import forms (ADR-MCP-0011 Amendment A1, Enforcement).
4. **Cross-feature dependencies go through modules.** If `OrdersModule` needs `UsersService`, `UsersModule` must `export` `UsersService` and `OrdersModule` must `import` `UsersModule`.
5. **`common/` is not a feature module.** It holds framework-level building blocks (filters, pipes, guards) that are registered globally in `main.ts` or imported as needed.
6. **`config/` is a global module.** `ConfigModule` is `@Global()` so `ConfigService` is injectable anywhere without re-importing.

## Consequences

**Positive:**
- One feature, one folder, code review and refactoring stay local
- Module boundaries are explicit (imports/exports), so cross-feature coupling is visible in the wiring, not hidden in import paths
- Maps directly onto NestJS DI scope (`module` and `request` scopes work as expected)
- Layer discipline preserved (Controller → Service → Repository), only the *grouping* changes
- New engineers find related files by feature name, not by layer name

**Negative:**
- Two `controllers/` and `services/` no longer exist as quick-reference indexes
- Engineers used to horizontal layering need to internalize the vertical convention
- Tiny features have one folder with two files (still better than one file in three folders)

## References

- `src/modules/widgets/` - Normative reference feature module (module + service + repository + model; its tool/resource files live in `src/mcp/`)
- `src/modules/health/` - Minimal feature module (controller + module only)
- `src/mcp/` - The MCP endpoint (ADR-0001), the Controller-equivalent layer for tools/resources/prompts
- `src/config/` - Global module pattern
- `src/common/` - Cross-cutting building blocks
- [ADR-0001: Stateless MCP server on Streamable HTTP](./0001-stateless-mcp-server-streamable-http.md)
- [ADR-0002: Use NestJS with Fastify](./0002-use-nestjs-with-fastify.md)
- `standards/typescript/architecture.md`
- Carried from the earlier service template.
