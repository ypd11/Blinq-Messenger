-- Remember processed client message IDs so retries cannot
-- create duplicate messages or deliveries.
CREATE TABLE IF NOT EXISTS message_idempotency (
    sender_user_id TEXT NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,

    client_message_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    recipient_user_id TEXT NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,

    payload_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,

    PRIMARY KEY (sender_user_id, client_message_id),
    UNIQUE (message_id)
);

-- Support cleanup of expired idempotency records.
CREATE INDEX IF NOT EXISTS idx_message_idempotency_created
    ON message_idempotency(created_at);