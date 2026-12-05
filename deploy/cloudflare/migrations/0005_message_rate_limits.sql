-- Track accepted message attempts for rolling-window rate limiting.
CREATE TABLE IF NOT EXISTS message_rate_limits (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);

-- Efficiently count recent messages for each user.
CREATE INDEX IF NOT EXISTS idx_message_rate_limits_user_created
    ON message_rate_limits(user_id, created_at);