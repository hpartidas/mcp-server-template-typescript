import 'dotenv/config';

import { defineConfig } from 'prisma/config';

// Prisma 7 configuration. Migrate/introspect read the connection URL from
// here; the runtime client connects via the pg driver adapter in
// src/prisma/prisma.service.ts. See the persistence ADR (ADR-MCP-0012).
//
// Migrations run against DIRECT_DATABASE_URL (a direct, non-pooled
// connection) — a transaction-mode pooler (Supabase's default) does not
// support the prepared statements/advisory locks `prisma migrate` needs.
// DATABASE_URL (pooled) is what the running app connects through at runtime.
// The fallback matches .env.example so `db:generate`/`build` work out of the
// box after clone (generate does not connect).
const databaseUrl =
  process.env['DIRECT_DATABASE_URL'] ??
  process.env['DATABASE_URL'] ??
  'postgresql://postgres:postgres@localhost:5432/app?schema=public';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: databaseUrl,
  },
  migrations: {
    path: 'prisma/migrations',
  },
});
