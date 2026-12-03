# TypeScript Architecture Patterns

## Purpose

TypeScript-specific architectural patterns and conventions. These complement the language-agnostic principles in `core/priority-framework.md`.

---

## TypeScript Configuration Reference

### Compiler Options (tsconfig.json)

Key compiler options that affect architecture and development:

| Option | Value | Effect |
|--------|-------|--------|
| `strict` | `true` | Enables all strict type-checking options |
| `noUncheckedIndexedAccess` | `true` | Array/object index access returns `T \| undefined` |
| `exactOptionalPropertyTypes` | `true` | Optional properties can't be explicitly `undefined` |
| `noEmit` | `true` | Type-checking only (Next.js handles compilation) |
| `isolatedModules` | `true` | Each file must be compilable independently |
| `moduleResolution` | `bundler` | Modern bundler-style resolution |

### Strict Mode Implications

With `strict: true`, these are enabled:

```typescript
// strictNullChecks: null and undefined are distinct types
let user: User;
user.name;  // Error: 'user' is possibly undefined

// strictPropertyInitialization: class properties must be initialized
class UserService {
  private repository: UserRepository;  // Error: not initialized
  // ✅ Fix: initialize in constructor or use definite assignment
  private repository!: UserRepository;  // OK with !
}

// noImplicitAny: must explicitly type 'any' parameters
function process(data) {}  // Error: implicit any
function process(data: unknown) {}  // ✅ OK
```

---

## Project Structure

### Recommended Layout

This template uses **NestJS module-based architecture** (see [ADR-MCP-0003](../../decisions/adr-mcp-0003-nestjs-module-based-architecture.md)), features are colocated vertically under `src/modules/`, with each feature owning its service, repository, model, and module wiring in a single folder. The MCP endpoint itself lives in `src/mcp/` (ADR-MCP-0001) and plays the Controller-equivalent role: one tool/resource/prompt per file, calling a feature's service.

```
src/
├── main.ts                            # Bootstrap (Fastify adapter, global filters)
├── app.module.ts                      # Root module — imports feature modules
├── common/                            # Cross-cutting concerns (not a feature module)
│   ├── exceptions/                    # AppError hierarchy
│   └── filters/                       # Global exception filter
├── config/                            # Global ConfigService + Zod schema
│   ├── config.module.ts
│   ├── config.service.ts
│   └── config.schema.ts
├── prisma/                            # Global Prisma module — shared client (ADR-MCP-0004)
│   ├── prisma.module.ts
│   └── prisma.service.ts
├── mcp/                                # The MCP endpoint (ADR-MCP-0001)
│   ├── tools/<domain>/<domain>-<verb>.tool.ts
│   ├── resources/, prompts/
│   └── auth/                          # Bearer verification, Protected Resource Metadata
├── upstream/<name>/<name>.client.ts   # One client per external API
└── modules/                           # All feature modules live here
    └── <feature>/                     # One folder per feature/bounded context
        ├── <feature>.module.ts        # Wires providers (no controller for MCP-only features)
        ├── <feature>.service.ts       # Business logic, orchestration, transactions
        ├── <feature>.service.spec.ts
        ├── <feature>.repository.ts    # Data access (Prisma)
        └── <feature>.model.ts         # Zod schema(s) + inferred domain type
```

### The Convention (Binding)

The layout above is not a suggestion, it is the repo convention, and the
**`src/modules/widgets/` module is the normative example**. Rules:

1. **Feature modules live under `src/modules/<feature>/`**, never flat under
   `src/`. Root-level `src/` folders are reserved for cross-cutting
   infrastructure (`common/`, `config/`, `prisma/`, `mcp/`, `upstream/`).
2. **Each feature owns the full set**: `<feature>.module.ts`,
   `<feature>.service.ts` (business logic), `<feature>.repository.ts`,
   `<feature>.model.ts` (Zod schema(s) + inferred domain type). There is no
   `<feature>.controller.ts` for an MCP-only feature; its tool/resource/prompt
   files live under `src/mcp/` instead (ADR-MCP-0001) and call the service.
3. **Repositories own ALL data access.** Every repository extends
   `BaseRepository`, which receives `PrismaService` and exposes the client
   only inside `logged_db_call` (ADR-MCP-0011 Amendment A1). **Services
   never import `PrismaService`**: a service importing it is a
   review-blocking violation (ADR-MCP-0003), and `eslint.config.mjs` fails
   the listed import forms (`CALL_LOGGING_BANS`). The one other consumer of `PrismaService` is `PrismaHealthCheck`,
   the readiness ping (ADR-MCP-0003 Amendment A1).
4. **A tool scopes every query to the caller from the verified token**
   (the `owner_key` of `read_verified_caller(ctx.http?.authInfo)`, see
   `widgets-get.tool.ts` and ADR-MCP-0010 A1), never from a tool argument. A destructive tool confirms through MRTR before it acts
   (see `widgets-delete.tool.ts` and ADR-MCP-0001).
5. When starting a real server, copy the widgets module's and its tool
   files' shape, then delete them and the `Widget` Prisma model.

### File Naming

```
kebab-case.purpose.ts

Examples:
- user.module.ts            # NestJS module
- user.controller.ts        # Controller
- user.service.ts           # Service
- user.repository.ts        # Repository
- user.controller.spec.ts   # Test (NestJS convention: .spec.ts)
- user.model.ts             # Zod schema + DTO class + domain type
```

---

## Path Aliases (tsconfig.json)

### Configured Aliases

Only one alias is configured:

| Alias | Maps To | Usage |
|-------|---------|-------|
| `@/*` | `./src/*` | Cross-feature imports |

NestJS code idiomatically uses relative imports within a feature folder and `@/*` for cross-feature references. The original horizontal-layer aliases (`@services/*`, `@repositories/*`, etc.) were removed when the template moved to module-based architecture (see [ADR-MCP-0003](../../decisions/adr-mcp-0003-nestjs-module-based-architecture.md)).

### Using Imports

```typescript
// ✅ Relative imports within the same feature
// src/modules/users/user.service.ts
import { UserRepository } from './user.repository';
import type { User } from './user.model';

// ✅ @/* for cross-feature imports
// src/modules/orders/order.service.ts
import { UserService } from '@/modules/users/user.service';
import { ConfigService } from '@/config/config.service';

// ❌ Avoid deep relative imports across features
import { UserService } from '../../users/user.service';
```

### Import Order

```typescript
// 1. Node built-ins
import { readFile } from 'fs/promises';

// 2. External packages
import { Injectable } from '@nestjs/common';
import { z } from 'zod';

// 3. Cross-feature imports via @/*
import { ConfigService } from '@/config/config.service';
import { AppError } from '@/common/exceptions';

// 4. Same-feature relative imports
import { UserRepository } from './user.repository';
import type { CreateUserDto } from './user.model';
```

---

## Layered Architecture

### Layer Responsibilities

```
┌─────────────────────────────────────────────┐
│  Controllers / Handlers / Components        │  ← HTTP/UI layer
│  - Input validation                         │
│  - Response formatting                      │
│  - Error translation                        │
├─────────────────────────────────────────────┤
│  Services                                   │  ← Business logic
│  - Business rules                           │
│  - Orchestration                            │
│  - Transaction boundaries                   │
├─────────────────────────────────────────────┤
│  Repositories                               │  ← Data access
│  - Database queries                         │
│  - External API calls                       │
│  - Caching                                  │
├─────────────────────────────────────────────┤
│  Domain Types / Entities                    │  ← Core types
│  - Business entities                        │
│  - Value objects                            │
└─────────────────────────────────────────────┘
```

### Dependency Direction

```typescript
// ✅ Dependencies flow downward
// Controllers → Services → Repositories → Types

// ❌ Never import upward
// Repository should NOT import from Service
// Service should NOT import from Controller
```

---

## Service Pattern

### Structure

```typescript
// src/modules/users/users.service.ts
import { Injectable } from '@nestjs/common';

import { ValidationError, NotFoundError } from '@/common/exceptions';

import { UserRepository } from './users.repository';
import type { User, CreateUserInput } from './users.model';

@Injectable()
export class UserService {
  constructor(private readonly userRepository: UserRepository) {}

  async createUser(input: CreateUserInput): Promise<User> {
    // Validation
    this.validateCreateInput(input);

    // Business logic
    const existingUser = await this.userRepository.find_by_email(input.email);
    if (existingUser) {
      throw new ValidationError('Email already registered', {
        field: 'email',
        value: input.email,
      });
    }

    // Persistence
    return this.userRepository.create(input);
  }

  async getUserById(id: string): Promise<User> {
    const user = await this.userRepository.find_by_id(id);
    if (!user) {
      throw new NotFoundError('User', id);
    }
    return user;
  }

  private validateCreateInput(input: CreateUserInput): void {
    if (!input.email.includes('@')) {
      throw new ValidationError('Invalid email format', {
        field: 'email',
        value: input.email,
      });
    }
  }
}
```

### Guidelines

- One service per domain concept
- Services contain business logic, not data access
- Services can call other services (but be careful of cycles)
- Keep services stateless when possible

---

## Repository Pattern

### Structure

```typescript
// src/modules/users/users.repository.ts
import { Injectable } from '@nestjs/common';

import { BaseRepository } from '@/common/observability/base.repository';

import type { User, CreateUserInput } from './users.model';

// No constructor: NestJS injects BaseRepository's own parameters. The
// client is reachable only as `db` inside logged_db_call, which logs one
// call.start/call.end pair per call (ADR-MCP-0011 Amendment A1).
@Injectable()
export class UserRepository extends BaseRepository {
  async find_by_id(id: string): Promise<User | null> {
    return this.logged_db_call('users.find_by_id', (db) =>
      db.user.findUnique({ where: { id } })
    );
  }

  async find_by_email(email: string): Promise<User | null> {
    return this.logged_db_call('users.find_by_email', (db) =>
      db.user.findUnique({ where: { email } })
    );
  }

  async create(input: CreateUserInput): Promise<User> {
    return this.logged_db_call('users.create', (db) =>
      db.user.create({ data: input })
    );
  }
}
```

### Guidelines

- Repositories only handle data access, and own ALL of it: `PrismaService` is injected into `BaseRepository` and into `PrismaHealthCheck` (the readiness ping, ADR-MCP-0003 Amendment A1), never into services or controllers. The readiness probe's controller injects `PrismaHealthCheck`; see CLAUDE.md § Database
- No business logic in repositories
- Return domain types, not ORM models (map if needed)
- One repository per aggregate root

---

## Dependency Injection

### NestJS DI (the norm in this template)

In this template, dependency injection is NestJS's: `@Injectable()` providers
wired by feature modules (`providers: [WidgetsService, WidgetsRepository]`),
constructor-injected. Do not hand-roll composition roots for application code.
The manual-DI pattern below applies only to standalone scripts/utilities that
run outside the Nest container.

### Manual DI (standalone scripts only)

```typescript
// composition-root.ts
import { PrismaClient } from '@prisma/client';
import { UserRepository } from '@/repositories/user.repository';
import { UserService } from '@/services/user.service';
import { OrderService } from '@/services/order.service';

export function createServices(prisma: PrismaClient) {
  const userRepository = new UserRepository(prisma);
  const userService = new UserService(userRepository);

  const orderRepository = new OrderRepository(prisma);
  const orderService = new OrderService(orderRepository, userService);

  return {
    userService,
    orderService,
  };
}

// Usage
const prisma = new PrismaClient();
const services = createServices(prisma);
```

### When to Skip DI

```typescript
// ✅ Skip DI for pure functions
export function calculateTax(amount: number, rate: number): number {
  return amount * rate;
}

// ✅ Skip DI for simple utilities
export function formatDate(date: Date): string {
  return date.toISOString().split('T')[0];
}

// ✅ Skip DI for constant configuration
export const CONFIG = {
  apiUrl: process.env.API_URL,
  timeout: 5000,
};
```

---

## Error Handling Architecture

### Error Hierarchy

```typescript
// errors/base.ts
export class ApplicationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number = 500,
    public readonly context?: Record<string, unknown>
  ) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace(this, this.constructor);
  }

  toJSON() {
    return {
      error: this.code,
      message: this.message,
      ...(this.context && { details: this.context }),
    };
  }
}

// errors/domain.ts
export class ValidationError extends ApplicationError {
  constructor(message: string, context?: Record<string, unknown>) {
    super(message, 'VALIDATION_ERROR', 400, context);
  }
}

export class NotFoundError extends ApplicationError {
  constructor(entity: string, id: string) {
    super(`${entity} not found: ${id}`, 'NOT_FOUND', 404, { entity, id });
  }
}

export class ConflictError extends ApplicationError {
  constructor(message: string, context?: Record<string, unknown>) {
    super(message, 'CONFLICT', 409, context);
  }
}

export class UnauthorizedError extends ApplicationError {
  constructor(message = 'Unauthorized') {
    super(message, 'UNAUTHORIZED', 401);
  }
}
```

### Error Translation at Boundaries

```typescript
// In API handler
export async function handleRequest(req: Request): Promise<Response> {
  try {
    const result = await userService.createUser(req.body);
    return Response.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof ApplicationError) {
      return Response.json(error.toJSON(), { status: error.statusCode });
    }
    // Log unexpected errors, return generic message
    console.error('Unexpected error:', error);
    return Response.json(
      { error: 'INTERNAL_ERROR', message: 'An unexpected error occurred' },
      { status: 500 }
    );
  }
}
```

---

## Module Organization

### Barrel Exports (Use Sparingly)

```typescript
// ✅ Good: Explicit exports for public API
// services/index.ts
export { UserService } from './user.service';
export { OrderService } from './order.service';
export type { CreateUserInput } from './user.service';

// ❌ Avoid: Re-exporting everything
export * from './user.service';
export * from './order.service';
// This can lead to circular dependencies and bundle bloat
```

### Feature-Based Organization (Alternative)

```typescript
// For larger applications, consider feature-based organization
src/
├── features/
│   ├── users/
│   │   ├── user.service.ts
│   │   ├── user.repository.ts
│   │   ├── user.types.ts
│   │   ├── user.controller.ts
│   │   └── __tests__/
│   ├── orders/
│   │   └── ...
│   └── products/
│       └── ...
├── shared/
│   ├── errors/
│   ├── utils/
│   └── types/
└── infrastructure/
    ├── database/
    └── http/
```

---

## React-Specific Patterns

### Component Architecture

```typescript
// ✅ Separate concerns
// UserCard.tsx - Presentation
export function UserCard({ user, onEdit }: UserCardProps): JSX.Element {
  return (
    <div>
      <h2>{user.name}</h2>
      <button onClick={() => onEdit(user.id)}>Edit</button>
    </div>
  );
}

// UserCardContainer.tsx - Logic
export function UserCardContainer({ userId }: { userId: string }): JSX.Element {
  const { data: user, isLoading } = useUser(userId);
  const navigate = useNavigate();

  if (isLoading) return <Skeleton />;
  if (!user) return <NotFound />;

  return <UserCard user={user} onEdit={(id) => navigate(`/users/${id}/edit`)} />;
}
```

### Custom Hooks

```typescript
// hooks/use-user.ts
export function useUser(id: string) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function fetchUser(): Promise<void> {
      try {
        setIsLoading(true);
        const data = await userService.getUserById(id);
        if (!cancelled) {
          setUser(data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err : new Error('Unknown error'));
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    fetchUser();

    return () => {
      cancelled = true;
    };
  }, [id]);

  return { user, isLoading, error };
}
```

---

## API Client Pattern

```typescript
// lib/api-client.ts
class ApiClient {
  constructor(private readonly baseUrl: string) {}

  async get<T>(path: string): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`);
    if (!response.ok) {
      throw await this.handleError(response);
    }
    return response.json();
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw await this.handleError(response);
    }
    return response.json();
  }

  private async handleError(response: Response): Promise<ApplicationError> {
    const body = await response.json().catch(() => ({}));
    return new ApplicationError(
      body.message || 'API request failed',
      body.code || 'API_ERROR',
      response.status
    );
  }
}

export const apiClient = new ApiClient(process.env.API_URL!);
```

---

## Quick Reference

### Configuration Quick Reference

| Config | File | Key Settings |
|--------|------|--------------|
| TypeScript | `tsconfig.json` | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` |
| Path Aliases | `tsconfig.json` | `@/*`, `@components/*`, `@services/*`, `@hooks/*`, `@utils/*`, `@types/*` |
| ESLint | `eslint.config.mjs` | Type-aware rules enabled with `project: './tsconfig.json'` |

### Architecture Patterns

| Pattern | When to Use |
|---------|-------------|
| Services | Business logic, orchestration |
| Repositories | Data access, external APIs |
| Manual DI | Most projects (simple, explicit) |
| Container DI | Large projects with many dependencies |
| Barrel exports | Public module APIs only |
| Feature folders | Large applications (10+ features) |
| Hooks | React state + effects |
| API Client | Centralized HTTP handling |

### Import Guidelines

| Import Type | Use When |
|-------------|----------|
| Path aliases (`@/*`) | Cross-module imports |
| Relative (`./`) | Same feature/module only |
| Type-only (`import type`) | Importing only types |
