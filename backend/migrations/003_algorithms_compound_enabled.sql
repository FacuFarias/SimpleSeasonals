ALTER TABLE algorithms
    ADD COLUMN IF NOT EXISTS compound_enabled BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE algorithms
SET compound_enabled = TRUE
WHERE compound_enabled IS DISTINCT FROM TRUE;