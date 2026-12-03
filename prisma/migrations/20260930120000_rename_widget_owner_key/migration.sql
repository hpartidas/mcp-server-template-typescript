-- ADR-MCP-0010 A1: the owner column now holds the caller's owner key
-- (`<principal_kind>:<subject>`, for example `user:alice`), not the bare
-- token subject.
--
-- 1. Rename the column and its index.
-- 2. Move every existing value into the `legacy:` namespace. New owner keys
--    always start with `user:` or `client:`, so no caller of the new code can
--    reach a pre-upgrade row, even one whose old subject was itself
--    `user:bob`. The deployer later maps each `legacy:<subject>` row to
--    `user:<subject>` or `client:<subject>` (README, Upgrading); the database
--    does not record which kind of token wrote a row, so no mapping is
--    guessed here.
--
-- Deploy order (no rolling deploy): stop every instance running the old
-- code, run `prisma migrate deploy`, optionally run the backfill, then start
-- the new code. Old code queries "ownerSub" and fails once this has run.
--
-- Reverse steps: prisma/rollback/20260930120000_rename_widget_owner_key.down.sql
-- (operator-run only, never applied by `migrate deploy`; ADR-MCP-0012 keeps
-- migrations forward-only).
ALTER TABLE "Widget" RENAME COLUMN "ownerSub" TO "ownerKey";
ALTER INDEX "Widget_ownerSub_idx" RENAME TO "Widget_ownerKey_idx";
UPDATE "Widget" SET "ownerKey" = 'legacy:' || "ownerKey";
