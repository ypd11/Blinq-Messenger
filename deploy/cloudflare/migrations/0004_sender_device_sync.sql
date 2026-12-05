-- Remember which device originally sent each message.
ALTER TABLE queued_messages
ADD COLUMN sender_device_id TEXT REFERENCES devices(id);

-- Find messages awaiting synchronization on sender devices.
CREATE INDEX IF NOT EXISTS idx_queued_messages_sender_device
ON queued_messages(from_user_id, sender_device_id, created_at);