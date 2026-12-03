-- Admin bootstrap for this server's Supabase Postgres schema and roles
-- (ADR-MCP-0012). Run ONCE per environment by a person with admin rights
-- (the Supabase project's `postgres` role), BEFORE the first
-- `prisma migrate deploy`. Idempotent: safe to re-run after a partial
-- failure or when a later migration needs a new extension.
--
-- Creates:
--   - the server's own schema
--   - <service>_owner: runs migrations (DDL), used only via DIRECT_DATABASE_URL
--   - <service>_app:   runs the server at runtime (data only), used only via
--                       DATABASE_URL
--   - grants scoped to that one schema, including default privileges so
--     tables created by FUTURE migrations are covered without re-running
--     this script
--   - explicit revokes from PUBLIC, anon and authenticated so the schema is
--     never reachable through Supabase's Data API or by any other role
--
-- Deliberately does NOT use `CREATE SCHEMA ... AUTHORIZATION` — that fails
-- on managed Supabase (see ADR-MCP-0012 Context). The schema is created by
-- the connecting admin role instead, and ownership is transferred with
-- ALTER SCHEMA.
--
-- The service name (matches `?schema=<service>` in DATABASE_URL /
-- DIRECT_DATABASE_URL) is REQUIRED on the command line:
-- `psql -v service_schema=<service> -f prisma/bootstrap.sql`. There is no
-- placeholder default — a run without it fails clearly instead of silently
-- bootstrapping the wrong schema. Pick real, secret passwords for both
-- roles out-of-band, never commit them. This file has no real credentials
-- in it.

\if :{?service_schema}
\else
\echo 'ERROR: service_schema is required. Run with: psql -v service_schema=<service> -f prisma/bootstrap.sql'
-- \quit's exit-code argument is not supported by every psql build (it is
-- silently ignored, leaving exit status 0 — a script failure CI and the
-- README would never notice). Force ON_ERROR_STOP for this script and raise
-- a real SQL error instead, which guarantees a non-zero exit regardless of
-- whether the caller passed -v ON_ERROR_STOP=1.
\set ON_ERROR_STOP 1
SELECT 1 / 0; -- intentionally invalid: aborts with a non-zero exit status
\endif
\set owner_role :service_schema '_owner'
\set app_role :service_schema '_app'

-- Roles: created only if they do not already exist (idempotent). Built with
-- \gexec (a query that returns zero or more SQL statements to run) rather
-- than a DO $$ ... $$ block, because psql's client-side :'var' substitution
-- does NOT happen inside dollar-quoted bodies — a DO block would see the
-- literal text ":'owner_role'", not the role name.
--
-- Passwords are NOT set here — set them out-of-band with
-- ALTER ROLE ... PASSWORD, or via Supabase project settings, then rotate
-- independently of this script.
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE', :'owner_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'owner_role')
\gexec

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE', :'app_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role')
\gexec

-- The connecting admin needs to be able to SET ROLE to <service>_owner to
-- transfer schema ownership and set default privileges "for role" it below
-- (both require membership, not just role existence). GRANT ROLE is
-- idempotent — re-granting an already-held membership is a no-op.
GRANT :"owner_role" TO CURRENT_USER;

-- Schema: created by the connecting admin (only if missing), then owned by
-- <service>_owner so migrations (which run AS that role over
-- DIRECT_DATABASE_URL) can create, alter and drop objects in it. Same
-- \gexec pattern as above, for the same reason.
SELECT format('CREATE SCHEMA %I', :'service_schema')
WHERE NOT EXISTS (
  SELECT 1 FROM information_schema.schemata WHERE schema_name = :'service_schema'
)
\gexec

ALTER SCHEMA :"service_schema" OWNER TO :"owner_role";

-- Extensions any migration needs go here, BEFORE the first migration that
-- references them (a migration referencing an extension that does not yet
-- exist blocks every later deploy — ADR-MCP-0012 Context). Example:
-- CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;

-- <service>_app: USAGE on the schema plus data privileges only (no DDL). No
-- ownership, no CREATE on the schema.
GRANT USAGE ON SCHEMA :"service_schema" TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA :"service_schema" TO :"app_role";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA :"service_schema" TO :"app_role";

-- Default privileges: tables/sequences created by LATER migrations (which
-- run as <service>_owner) automatically carry the same app-role grants,
-- without re-running this script per migration.
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" IN SCHEMA :"service_schema"
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" IN SCHEMA :"service_schema"
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_role";

-- Least privilege (MCP-NFR-SEC-0011): PUBLIC, anon and authenticated get
-- NOTHING on this schema. A SQL bug or injection in the server (running as
-- <service>_app) cannot alter or drop objects — no DDL grant exists to use
-- — and Supabase's Data API (which serves anon/authenticated) cannot reach
-- this schema at all, on top of it not being in the API's exposed-schemas
-- list.
REVOKE ALL ON SCHEMA :"service_schema" FROM PUBLIC;
REVOKE ALL ON SCHEMA :"service_schema" FROM anon;
REVOKE ALL ON SCHEMA :"service_schema" FROM authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA :"service_schema" FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA :"service_schema" FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" IN SCHEMA :"service_schema"
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" IN SCHEMA :"service_schema"
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;

-- NOTE: do not add this schema to Supabase's exposed-schemas (Data API)
-- setting in the project dashboard/config — MCP-NFR-SEC-0011 depends on it
-- staying unexposed, on top of the grant revokes above.
