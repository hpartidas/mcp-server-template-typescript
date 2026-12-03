-- Reverse of prisma/migrations/20260930120000_rename_widget_owner_key.
-- Run by an operator, in one transaction, only to return to code released
-- before the owner key (v1.0.2 or earlier). Order: stop every instance of the
-- new code, run this script, then start the old code.
--
-- The tables live in the server's own schema (ADR-MCP-0012), which psql does
-- not select on its own, so pass it as a variable, as the owner role:
--
--   psql "postgresql://<service>_owner:<password>@<host>:5432/postgres" \
--     -v ON_ERROR_STOP=1 -v schema=<service> \
--     -f prisma/rollback/20260930120000_rename_widget_owner_key.down.sql
--
-- Without -v schema the script stops at the SET LOCAL line and changes
-- nothing.
--
-- The old code keys rows by the bare subject, so every prefix is stripped:
-- `legacy:` from rows never backfilled, and `user:` / `client:` from rows
-- written or backfilled by the new code. A user and a client with the same
-- subject string then share rows again, as they did before the upgrade.
BEGIN;
SET LOCAL search_path TO :"schema";
-- One UPDATE with CASE, so each row loses exactly one prefix: a row stored
-- as `legacy:user:bob` (old subject `user:bob`) goes back to `user:bob`.
UPDATE "Widget" SET "ownerKey" = CASE
    WHEN "ownerKey" LIKE 'legacy:%' THEN substring("ownerKey" FROM 8)
    WHEN "ownerKey" LIKE 'user:%' THEN substring("ownerKey" FROM 6)
    WHEN "ownerKey" LIKE 'client:%' THEN substring("ownerKey" FROM 8)
    ELSE "ownerKey"
  END;
ALTER INDEX "Widget_ownerKey_idx" RENAME TO "Widget_ownerSub_idx";
ALTER TABLE "Widget" RENAME COLUMN "ownerKey" TO "ownerSub";
DELETE FROM "_prisma_migrations"
  WHERE migration_name = '20260930120000_rename_widget_owner_key';
COMMIT;
