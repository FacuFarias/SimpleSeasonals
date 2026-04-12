CREATE TABLE IF NOT EXISTS app_users (
    id BIGSERIAL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    email TEXT NOT NULL DEFAULT '',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT app_users_role_check CHECK (role IN ('admin', 'user'))
);

INSERT INTO app_users (slug, name, role, email)
VALUES ('admin', 'Administrador', 'admin', '')
ON CONFLICT (slug) DO NOTHING;

ALTER TABLE algorithms
    ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES app_users (id) ON DELETE CASCADE;

ALTER TABLE backtest_jobs
    ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES app_users (id) ON DELETE CASCADE;

ALTER TABLE compound_strategies
    ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES app_users (id) ON DELETE CASCADE;

ALTER TABLE signals
    ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES app_users (id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS user_notification_settings (
    user_id BIGINT PRIMARY KEY REFERENCES app_users (id) ON DELETE CASCADE,
    telegram_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    telegram_bot_token TEXT NOT NULL DEFAULT '',
    email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    email_subject_prefix TEXT NOT NULL DEFAULT 'SimpleSeasonal',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_telegram_chats (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, chat_id)
);

CREATE TABLE IF NOT EXISTS user_email_recipients (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, email)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_compound_strategies_owner_name_lower
    ON compound_strategies (COALESCE(owner_user_id, 0), LOWER(name));

DROP INDEX IF EXISTS idx_compound_strategies_name_lower;

CREATE INDEX IF NOT EXISTS idx_algorithms_owner_user_id
    ON algorithms (owner_user_id, source_type, slug);

CREATE INDEX IF NOT EXISTS idx_backtest_jobs_owner_user_id
    ON backtest_jobs (owner_user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_signals_owner_user_id
    ON signals (owner_user_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_user_telegram_chats_user_id
    ON user_telegram_chats (user_id, LOWER(name), id);

CREATE INDEX IF NOT EXISTS idx_user_email_recipients_user_id
    ON user_email_recipients (user_id, LOWER(name), id);

INSERT INTO user_notification_settings (user_id, telegram_enabled, telegram_bot_token, email_enabled, email_subject_prefix)
SELECT u.id,
       COALESCE(t.enabled, FALSE),
       COALESCE(t.bot_token, ''),
       FALSE,
       'SimpleSeasonal'
FROM app_users u
LEFT JOIN telegram_settings t ON t.id = 1
WHERE u.slug = 'admin'
ON CONFLICT (user_id) DO UPDATE SET
    telegram_enabled = EXCLUDED.telegram_enabled,
    telegram_bot_token = EXCLUDED.telegram_bot_token,
    updated_at = NOW();

INSERT INTO user_telegram_chats (user_id, name, chat_id, enabled)
SELECT u.id, c.name, c.chat_id, c.enabled
FROM app_users u
JOIN telegram_chats c ON TRUE
WHERE u.slug = 'admin'
ON CONFLICT (user_id, chat_id) DO UPDATE SET
    name = EXCLUDED.name,
    enabled = EXCLUDED.enabled,
    updated_at = NOW();