CREATE TABLE IF NOT EXISTS algorithms (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    symbol TEXT NOT NULL DEFAULT '',
    timeframe TEXT NOT NULL DEFAULT '',
    market TEXT NOT NULL DEFAULT 'seasonal',
    engine_name TEXT NOT NULL,
    history_limit INTEGER NOT NULL DEFAULT 80,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    params_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_type TEXT NOT NULL DEFAULT 'default',
    parent_slug TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS telegram_settings (
    id INTEGER PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    bot_token TEXT,
    chat_id TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT telegram_settings_singleton CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS telegram_chats (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    chat_id TEXT NOT NULL UNIQUE,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS algorithm_runtime (
    algorithm_slug TEXT PRIMARY KEY REFERENCES algorithms (slug) ON DELETE CASCADE,
    last_action TEXT NOT NULL DEFAULT 'flat',
    entry_price DOUBLE PRECISION,
    entry_close_time BIGINT,
    last_checked_close_time BIGINT,
    last_signal_close_time BIGINT,
    last_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS signals (
    id BIGSERIAL PRIMARY KEY,
    algorithm_slug TEXT NOT NULL REFERENCES algorithms (slug) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT NOT NULL,
    price DOUBLE PRECISION NOT NULL,
    close_time BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS backtest_jobs (
    id TEXT PRIMARY KEY,
    algorithm_id TEXT NOT NULL,
    dataset_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    market TEXT NOT NULL,
    asset_class TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    request_json JSONB NOT NULL,
    progress_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
    progress_message TEXT NOT NULL DEFAULT '',
    result_json JSONB,
    error_text TEXT,
    created_algorithm_slug TEXT REFERENCES algorithms (slug) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_algorithms_source_type ON algorithms (source_type);
CREATE INDEX IF NOT EXISTS idx_algorithms_engine_name ON algorithms (engine_name);
CREATE INDEX IF NOT EXISTS idx_backtest_jobs_status ON backtest_jobs (status);
CREATE INDEX IF NOT EXISTS idx_signals_algorithm_slug ON signals (algorithm_slug, id DESC);
CREATE INDEX IF NOT EXISTS idx_telegram_chats_name ON telegram_chats (LOWER(name), id);