
-- Register individual Blinq installations.
CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform TEXT NOT NULL DEFAULT 'unknown',
    device_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_devices_user_id
    ON devices(user_id);

-- Associate each authentication session with its device.
ALTER TABLE sessions
    ADD COLUMN device_id TEXT REFERENCES devices(id);

CREATE INDEX IF NOT EXISTS idx_sessions_device_id
    ON sessions(device_id);
