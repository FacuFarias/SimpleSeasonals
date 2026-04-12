ALTER TABLE app_users
    ADD COLUMN IF NOT EXISTS account_tier TEXT NOT NULL DEFAULT 'normal';

ALTER TABLE app_users
    DROP CONSTRAINT IF EXISTS app_users_account_tier_check;

UPDATE app_users
SET account_tier = 'normal'
WHERE COALESCE(account_tier, '') NOT IN ('normal', 'premium');

ALTER TABLE app_users
    ADD CONSTRAINT app_users_account_tier_check CHECK (account_tier IN ('normal', 'premium'));
