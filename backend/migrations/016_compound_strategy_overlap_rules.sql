ALTER TABLE compound_strategies
    ADD COLUMN IF NOT EXISTS overlap_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb;