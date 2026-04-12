CREATE TABLE IF NOT EXISTS compound_strategies (
    id BIGSERIAL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    overlap_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_compound_strategies_name_lower
    ON compound_strategies (LOWER(name));

CREATE TABLE IF NOT EXISTS compound_strategy_items (
    id BIGSERIAL PRIMARY KEY,
    strategy_id BIGINT NOT NULL REFERENCES compound_strategies (id) ON DELETE CASCADE,
    algorithm_slug TEXT NOT NULL REFERENCES algorithms (slug) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (strategy_id, algorithm_slug),
    UNIQUE (strategy_id, position)
);

CREATE INDEX IF NOT EXISTS idx_compound_strategy_items_strategy
    ON compound_strategy_items (strategy_id, position);

CREATE INDEX IF NOT EXISTS idx_compound_strategy_items_algorithm
    ON compound_strategy_items (algorithm_slug);