-- Board versions and firmwares without binary ---------------------------------------------------------------
-- The collars report their board (hardware) on boot: 1 = prototype, 2 = v10C. Each firmware is built for one
-- board. A firmware can be only documented (no binary), and its binary uploaded or removed later.

ALTER TABLE collars ADD COLUMN board_version smallint
  CONSTRAINT collars_board_version_check CHECK (board_version BETWEEN 1 AND 15);
COMMENT ON COLUMN collars.board_version IS 'Board reported on boot; null = not reported yet (prototype)';

-- The existing firmwares are for the prototype
ALTER TABLE firmwares ADD COLUMN board_version smallint NOT NULL DEFAULT 1
  CONSTRAINT firmwares_board_version_check CHECK (board_version BETWEEN 1 AND 15);
ALTER TABLE firmwares ALTER COLUMN board_version DROP DEFAULT;

-- Code and version are unique for each board (deleted firmwares included, as before)
DROP INDEX firmwares_code_key;
CREATE UNIQUE INDEX firmwares_code_key ON firmwares (code, board_version);
DROP INDEX firmwares_version_key;
CREATE UNIQUE INDEX firmwares_version_key ON firmwares (version, board_version);

-- The binary is optional: all its fields, or none
ALTER TABLE firmwares
  ALTER COLUMN filename DROP NOT NULL,
  ALTER COLUMN size DROP NOT NULL,
  ALTER COLUMN md5 DROP NOT NULL,
  ALTER COLUMN sha256 DROP NOT NULL,
  ADD CONSTRAINT firmwares_binary_check CHECK (
    (filename IS NULL) = (size IS NULL)
    AND (filename IS NULL) = (md5 IS NULL)
    AND (filename IS NULL) = (sha256 IS NULL)
  );

-- Result of the installation that the collar reports after an OTA (otaResult of its 'ota' message)
ALTER TABLE command_targets
  ADD COLUMN ota_result smallint,
  ADD COLUMN ota_result_at timestamp with time zone;
