import { StoredMessage } from "./types";

const BLINQ_DOMAIN = "blinqm.net";

const MAX_QUEUED_MESSAGES_PER_USER = 200;
const MAX_QUEUED_TEXT_BYTES_PER_USER = 1024 * 1024;
const MAX_MESSAGES_PER_USER_PER_MINUTE = 120;

function getUtf8ByteLength(value: string): number {
    return new TextEncoder().encode(value).length;
}

export interface MessageRecipient {
    id: string;
    username: string;
}

/**
 * Accepts either a username or a full Blinq ID.
 * Example: alice or alice@blinqm.net
 */
export function normalizeBlinqId(value: string): string {
    let username = String(value || "").trim().toLowerCase();

    const suffix = `@${BLINQ_DOMAIN}`;

    if (username.endsWith(suffix)) {
        username = username.slice(0, -suffix.length);
    }

    return username;
}

/**
 * Resolve a recipient's Blinq ID to their internal database ID.
 */
export async function resolveRecipient(
    db: D1Database,
    blinqId: string
): Promise<MessageRecipient | null> {
    const username = normalizeBlinqId(blinqId);

    if (!username || username.length > 128) {
        return null;
    }

    return await db.prepare(`
        SELECT id, username
        FROM users
        WHERE username = ?
        LIMIT 1
    `)
        .bind(username)
        .first<MessageRecipient>();
}

/**
 * Contacts are stored as a pair of user IDs.
 * Check both directions because either user may be "a" or "b".
 */
export async function areContacts(
    db: D1Database,
    firstUserId: string,
    secondUserId: string
): Promise<boolean> {
    if (!firstUserId || !secondUserId ||
        firstUserId === secondUserId) {
        return false;
    }

    const result = await db.prepare(`
        SELECT 1 AS accepted
        FROM contacts
        WHERE (a = ? AND b = ?)
           OR (a = ? AND b = ?)
        LIMIT 1
    `)
        .bind(
            firstUserId,
            secondUserId,
            secondUserId,
            firstUserId
        )
        .first<{ accepted: number }>();

    return result !== null;
}


export interface SaveMessageInput {
    senderUserId: string;
	senderDeviceId: string;
    recipientUserId: string;
    clientMessageId: string;
    payloadHash: string;
    kind: "text" | "image";
    body: string;
    isHtml: boolean;
    fileName: string;
    mimeType: string;
    imageId: string;
    size: number;
}

export type SaveMessageResult =
    | {
        ok: true;
        messageId: string;
        duplicate: boolean;
        createdAt: string;
    }
    | {
        ok: false;
        code: string;
        message: string;
    };

/**
 * Persist a message and create delivery records for all
 * devices currently registered to the recipient.
 */


export async function saveMessage(
    db: D1Database,
    input: SaveMessageInput
): Promise<SaveMessageResult> {
    const messageId = crypto.randomUUID();
    const rateLimitId = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    const expirationDate = new Date(
        Date.now() - 7 * 24 * 60 * 60 * 1000
    ).toISOString();

    const rateLimitCutoff = new Date(
        Date.now() - 60 * 1000
    ).toISOString();

    const bodyBytes = getUtf8ByteLength(input.body);

    await db.batch([
        // Remove this user's expired rate-limit entries.
        db.prepare(`
            DELETE FROM message_rate_limits
            WHERE user_id = ?
              AND created_at <= ?
        `).bind(
            input.senderUserId,
            rateLimitCutoff
        ),

        // Reserve a rate-limit slot only for a genuinely new message.
        db.prepare(`
            INSERT INTO message_rate_limits (
                id,
                user_id,
                created_at
            )
            SELECT ?, ?, ?
            WHERE NOT EXISTS (
                SELECT 1
                FROM message_idempotency
                WHERE sender_user_id = ?
                  AND client_message_id = ?
            )
            AND (
                SELECT COUNT(*)
                FROM message_rate_limits
                WHERE user_id = ?
                  AND created_at > ?
            ) < ?
            AND (
                ? != 'text'
                OR (
                    (
                        SELECT COUNT(*)
                        FROM queued_messages q
                        WHERE q.to_user_id = ?
                          AND q.kind = 'text'
                          AND q.created_at >= ?
                          AND (
    NOT EXISTS (
        SELECT 1
        FROM message_deliveries d
        WHERE d.message_id = q.id
    )
    OR EXISTS (
        SELECT 1
        FROM message_deliveries d
        WHERE d.message_id = q.id
          AND d.delivered_at IS NULL
    )
)
                    ) < ?
                    AND
                    (
                        SELECT COALESCE(
                            SUM(length(CAST(q.body AS BLOB))),
                            0
                        )
                        FROM queued_messages q
                        WHERE q.to_user_id = ?
                          AND q.kind = 'text'
                          AND q.created_at >= ?
                          AND EXISTS (
                              SELECT 1
                              FROM message_deliveries d
                              WHERE d.message_id = q.id
                                AND d.delivered_at IS NULL
                          )
                    ) + ? <= ?
                )
            )
        `).bind(
            rateLimitId,
            input.senderUserId,
            createdAt,
            input.senderUserId,
            input.clientMessageId,
            input.senderUserId,
            rateLimitCutoff,
            MAX_MESSAGES_PER_USER_PER_MINUTE,
            input.kind,
            input.recipientUserId,
            expirationDate,
            MAX_QUEUED_MESSAGES_PER_USER,
            input.recipientUserId,
            expirationDate,
            bodyBytes,
            MAX_QUEUED_TEXT_BYTES_PER_USER
        ),

        // Reserve the client message ID only after obtaining a rate slot.
        db.prepare(`
            INSERT OR IGNORE INTO message_idempotency (
                sender_user_id,
                client_message_id,
                message_id,
                recipient_user_id,
                payload_hash,
                created_at
            )
            SELECT ?, ?, ?, ?, ?, ?
            WHERE EXISTS (
                SELECT 1
                FROM message_rate_limits
                WHERE id = ?
                  AND user_id = ?
            )
        `).bind(
            input.senderUserId,
            input.clientMessageId,
            messageId,
            input.recipientUserId,
            input.payloadHash,
            createdAt,
            rateLimitId,
            input.senderUserId
        ),

        // Only the request that owns the reservation creates the message.
        db.prepare(`
            INSERT INTO queued_messages (
    id,
    from_user_id,
    sender_device_id,
    to_user_id,
    kind,
    body,
    is_html,
    file_name,
    mime_type,
    image_id,
    size,
    data,
    created_at
)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?
            WHERE EXISTS (
                SELECT 1
                FROM message_idempotency
                WHERE sender_user_id = ?
                  AND client_message_id = ?
                  AND message_id = ?
                  AND payload_hash = ?
            )
        `).bind(
            messageId,
            input.senderUserId,
            input.recipientUserId,
            input.kind,
            input.body,
            input.isHtml ? 1 : 0,
            input.fileName,
            input.mimeType,
            input.imageId,
            input.size,
            createdAt,
            input.senderUserId,
            input.clientMessageId,
            messageId,
            input.payloadHash
        ),

        // Create one pending delivery per active recipient device.
        db.prepare(`
            INSERT INTO message_deliveries (
                message_id,
                device_id,
                created_at
            )
            SELECT ?, id, ?
            FROM devices
            WHERE user_id = ?
              AND revoked_at IS NULL
              AND EXISTS (
                  SELECT 1
                  FROM message_idempotency
                  WHERE sender_user_id = ?
                    AND client_message_id = ?
                    AND message_id = ?
                    AND payload_hash = ?
              )
        `).bind(
            messageId,
            createdAt,
            input.recipientUserId,
            input.senderUserId,
            input.clientMessageId,
            messageId,
            input.payloadHash
        )
    ]);

    // Read the reservation after the batch.
    const existing = await db.prepare(`
        SELECT message_id, payload_hash, created_at
        FROM message_idempotency
        WHERE sender_user_id = ?
          AND client_message_id = ?
        LIMIT 1
    `)
        .bind(input.senderUserId, input.clientMessageId)
        .first<{
            message_id: string;
            payload_hash: string;
            created_at: string;
        }>();

    if (!existing) {
        const rateCount = await db.prepare(`
            SELECT COUNT(*) AS count
            FROM message_rate_limits
            WHERE user_id = ?
              AND created_at > ?
        `)
            .bind(input.senderUserId, rateLimitCutoff)
            .first<{ count: number }>();

        if ((rateCount?.count ?? 0) >= MAX_MESSAGES_PER_USER_PER_MINUTE) {
            return {
                ok: false,
                code: "RATE_LIMITED",
                message: "You are sending messages too quickly. Please try again later."
            };
        }

        return {
            ok: false,
            code: "QUEUE_FULL",
            message: "The recipient's pending message queue is full. Please try again later."
        };
    }

    if (existing.payload_hash !== input.payloadHash) {
        return {
            ok: false,
            code: "MESSAGE_ID_REUSED",
            message: "This client message ID was already used for different content."
        };
    }

    return {
        ok: true,
        messageId: existing.message_id,
        duplicate: existing.message_id !== messageId,
        createdAt: existing.created_at
    };
}


/**
 * Acknowledge that a device has received and stored a message.
 *
 * Revoked devices are removed from delivery tracking and no
 * longer prevent a message from being deleted.
 */
export async function acknowledgeMessageDelivery(
    db: D1Database,
    messageId: string,
    deviceId: string,
    recipientUserId: string
): Promise<boolean> {
    const acknowledgedAt = new Date().toISOString();

    const results = await db.batch([
        // Only the actual recipient's active device can acknowledge.
        db.prepare(`
            UPDATE message_deliveries
            SET delivered_at = ?
            WHERE message_id = ?
              AND device_id = ?
              AND delivered_at IS NULL
              AND EXISTS (
                  SELECT 1
                  FROM devices
                  WHERE devices.id = ?
                    AND devices.user_id = ?
                    AND devices.revoked_at IS NULL
              )
              AND EXISTS (
                  SELECT 1
                  FROM queued_messages
                  WHERE queued_messages.id = ?
                    AND queued_messages.to_user_id = ?
              )
        `).bind(
            acknowledgedAt,
            messageId,
            deviceId,
            deviceId,
            recipientUserId,
            messageId,
            recipientUserId
        ),

        // Remove delivery records belonging to revoked devices.
        db.prepare(`
            DELETE FROM message_deliveries
            WHERE message_id = ?
              AND device_id IN (
                  SELECT id
                  FROM devices
                  WHERE revoked_at IS NOT NULL
              )
        `).bind(messageId),

        // Delete the message after at least one valid device
        // has acknowledged it and no pending deliveries remain.
        db.prepare(`
            DELETE FROM queued_messages
            WHERE id = ?
              AND EXISTS (
                  SELECT 1
                  FROM message_deliveries
                  WHERE message_id = ?
                    AND delivered_at IS NOT NULL
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM message_deliveries
                  WHERE message_id = ?
                    AND delivered_at IS NULL
              )
        `).bind(messageId, messageId, messageId)
		
		]);

		return (results[0]?.meta.changes ?? 0) > 0;
}


/**
 * Retrieve messages still pending for one authenticated device.
 * Messages older than seven days are excluded.
 */
export async function getPendingMessages(
    db: D1Database,
    userId: string,
    deviceId: string
): Promise<StoredMessage[]> {
    const expirationDate = new Date(
        Date.now() - 7 * 24 * 60 * 60 * 1000
    ).toISOString();

    const result = await db.prepare(`
        SELECT
            q.id,
            q.from_user_id AS fromUserId,
            q.to_user_id AS toUserId,
            q.kind,
            q.body,
            q.is_html AS isHtmlValue,
            q.file_name AS fileName,
            q.mime_type AS mimeType,
            q.image_id AS imageId,
            q.size,
            q.created_at AS createdAt
        FROM queued_messages q
        INNER JOIN message_deliveries d
            ON d.message_id = q.id
        INNER JOIN devices dev
            ON dev.id = d.device_id
        WHERE q.to_user_id = ?
          AND d.device_id = ?
          AND dev.user_id = ?
          AND dev.revoked_at IS NULL
          AND d.delivered_at IS NULL
          AND q.created_at >= ?
        ORDER BY q.created_at ASC
    `)
        .bind(
            userId,
            deviceId,
            userId,
            expirationDate
        )
        .all<{
            id: string;
            fromUserId: string;
            toUserId: string;
            kind: "text" | "image";
            body: string;
            isHtmlValue: number;
            fileName: string;
            mimeType: string;
            imageId: string;
            size: number;
            createdAt: string;
        }>();

    return (result.results || []).map(row => ({
        ...row,
        isHtml: row.isHtmlValue === 1
    }));
}


/**
 * Remove messages and idempotency records older than seven days.
 * Message delivery records are removed automatically through
 * the queued_messages foreign-key cascade.
 */
export async function cleanupExpiredMessages(
    db: D1Database
): Promise<void> {
    const expirationDate = new Date(
        Date.now() - 7 * 24 * 60 * 60 * 1000
    ).toISOString();

    await db.batch([
        db.prepare(`
            DELETE FROM queued_messages
            WHERE created_at < ?
        `).bind(expirationDate),

        db.prepare(`
            DELETE FROM message_idempotency
            WHERE created_at < ?
        `).bind(expirationDate)
    ]);
}


