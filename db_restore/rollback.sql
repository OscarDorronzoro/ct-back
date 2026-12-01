-- Rollback of the database when the system goes back to a previous version.
-- Only what would break the previous version: new tables, nullable columns and data it doesn't read
-- stay (they don't bother it, and a later deploy finds them in place).
-- Run it BEFORE deploying the previous version. One section per version to go back to, newest first.



-- Back to v1.2.0 -------------------------------------------------------------------------------------------

-- v1.2.0 creates firmwares without a board: they are for the prototype, as before.
ALTER TABLE firmwares ALTER COLUMN board_version SET DEFAULT 1;

-- v1.2.0 expects every firmware with its binary. Firmwares only documented (or whose binary was removed)
-- are hidden from it as deleted; they can't be restored as they were from here.
UPDATE firmwares SET deleted_at = now() WHERE filename IS NULL AND deleted_at IS NULL;
