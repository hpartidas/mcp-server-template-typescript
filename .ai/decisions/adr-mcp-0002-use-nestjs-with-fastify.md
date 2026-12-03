# ADR-MCP-0002: Use NestJS with Fastify

**Date**: 2026-05
**Status**: Accepted

## Context

An earlier Express-based service template (from which this template was derived) provided minimal structure: as projects grew, the same primitives were re-implemented per project, a custom DI mechanism, async error wrappers, middleware ordering conventions, lifecycle hooks, request-scoped context, and exception filters. Each implementation drifted, raising onboarding cost and review surface. Express remains the right choice for a user-facing platform surface; for internal service-to-service microservices this template starts from a framework that ships those primitives.

We need a framework that:
- Provides a built-in module/DI system so service boundaries are explicit
- Has first-class TypeScript ergonomics (decorators, metadata reflection, typed DI)
- Offers consistent lifecycle and graceful shutdown hooks
- Standardizes exception handling, pipes (validation), guards (auth), and interceptors (cross-cutting)
- Keeps high HTTP throughput suitable for our latency budgets
- Is widely adopted so engineers transferring across services find a familiar shape

## Decision

Use **NestJS 11.x** as the application framework, running on **Fastify** via `@nestjs/platform-fastify`.

- **Adapter:** Fastify (not the NestJS default Express). Fastify delivers ~2x throughput, schema-first request handling, and a leaner plugin model. NestJS abstracts the adapter so application code remains adapter-agnostic for handlers/controllers; only `main.ts` bootstrap and Fastify-specific plugins (`@fastify/helmet`, `@fastify/compress`) touch the adapter directly.
- **Module system:** CommonJS. NestJS, decorators, `reflect-metadata`, and `ts-jest` ship as CJS; ESM-on-Nest is workable but adds friction (extension-suffix imports, ts-jest ESM mode quirks). CJS keeps the toolchain on the well-trodden path.
- **Validation:** [Zod](./0005-zod-for-runtime-validation.md) schemas passed through `ScopedRegistrar` to the MCP SDK's `registerTool`/`registerResource`/`registerPrompt` (ADR-0001; amended 2026-09 by ADR-MCP-0010 A1, which bans calling the SDK methods directly) for the MCP surface; the health and well-known controllers take no input. This template does not use `nestjs-zod` or a global `ZodValidationPipe` (the service-template ancestor did, for its REST DTOs).
- **Exception handling:** A single global `AllExceptionsFilter` maps:
  - `AppError` (domain) → `statusCode` + `code`
  - `ZodError` → 400 + `details`
  - `HttpException` (NestJS) → its status, with NestJS body normalization
  - Unknown `Error` → 500, message hidden in production

## Consequences

**Positive:**
- Explicit module boundaries and DI replace ad-hoc `app.use()` wiring
- Pipes, guards, interceptors, and filters replace middleware spaghetti with typed extension points
- `nest start --watch` + `nest build` replace bespoke tsx/tsc scripts
- Fastify throughput meets latency targets without rewriting on a hot path
- Built-in lifecycle hooks (`onModuleInit`, `onApplicationShutdown`) enable graceful migrations, DB pool drain, telemetry flush

**Negative:**
- Decorator-heavy code surfaces `@typescript-eslint/no-unsafe-*` noise; mitigated by typed providers and per-file overrides where unavoidable
- Larger framework footprint than Express
- Some NestJS tutorials assume Express adapter; Fastify equivalents required for helmet/compression
- Newcomers must learn NestJS module/provider model

## References

- `src/main.ts` - Bootstrap with `FastifyAdapter`
- `src/app.module.ts` - Root module composition
- `src/common/filters/all-exceptions.filter.ts` - Global exception filter
- [ADR-0003: NestJS Module-Based Architecture](./0003-nestjs-module-based-architecture.md)
- [ADR-0005: Zod for Runtime Validation](./0005-zod-for-runtime-validation.md)
- Carried from the earlier service template.
