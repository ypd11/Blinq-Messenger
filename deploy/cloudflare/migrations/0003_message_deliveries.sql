-- Track delivery independently for every registered device.
CREATE TABLE IF NOT EXISTS message_deliveries (
    message_id TEXT NOT NULL
        REFERENCES queued_messages(id) ON DELETE CASCADE,

    device_id TEXT NOT NULL
        REFERENCES devices(id) ON DELETE CASCADE,

    created_at TEXT NOT NULL,
    delivered_at TEXT,

    PRIMARY KEY (message_id, device_id)
);

-- Find pending messages for a device efficiently.
CREATE INDEX IF NOT EXISTS idx_message_deliveries_device_pending
    ON message_deliveries(device_id, created_at)
    WHERE delivered_at IS NULL;

-- Find all device deliveries associated with a message.
CREATE INDEX IF NOT EXISTS idx_message_deliveries_message
    ON message_deliveries(message_id);