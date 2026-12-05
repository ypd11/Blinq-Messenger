
import { env } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { signUp, signIn } from "../src/auth/authentication";
import {
    saveMessage,
    getPendingMessages,
    acknowledgeMessageDelivery,
	cleanupExpiredMessages
} from "../src/messaging/repository";

describe("Messaging repository", () => {
    it("delivers independently to multiple devices", async () => {
        const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

        const sender = await signUp(env.BLINQ_DB, {
            username: `sender_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID(),
            platform: "windows"
        });

        const recipient = await signUp(env.BLINQ_DB, {
            username: `recipient_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID(),
            platform: "windows"
        });

        expect(sender.ok).toBe(true);
        expect(recipient.ok).toBe(true);

        if (!sender.ok || !recipient.ok) return;

        const androidDeviceId = crypto.randomUUID();

        const android = await signIn(
            env.BLINQ_DB,
            `recipient_${suffix}`,
            "TestPassword123!",
            {
                deviceId: androidDeviceId,
                platform: "android"
            }
        );

        expect(android.ok).toBe(true);
        if (!android.ok) return;

        const windowsDeviceId = recipient.deviceId;

        const saved = await saveMessage(env.BLINQ_DB, {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "test-payload-hash",
            kind: "text",
            body: "Hello from Blinq!",
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        });

        expect(saved.ok).toBe(true);
        if (!saved.ok) return;

        const windowsPending = await getPendingMessages(
            env.BLINQ_DB,
            recipient.user.id,
            windowsDeviceId
        );

        const androidPending = await getPendingMessages(
            env.BLINQ_DB,
            recipient.user.id,
            androidDeviceId
        );

        expect(windowsPending).toHaveLength(1);
        expect(androidPending).toHaveLength(1);
        expect(windowsPending[0].body).toBe("Hello from Blinq!");

        // Windows acknowledges. Android must still have its copy.
        await acknowledgeMessageDelivery(
            env.BLINQ_DB,
            saved.messageId,
            windowsDeviceId,
            recipient.user.id
        );

        const windowsAfterAck = await getPendingMessages(
            env.BLINQ_DB,
            recipient.user.id,
            windowsDeviceId
        );

        const androidAfterWindowsAck = await getPendingMessages(
            env.BLINQ_DB,
            recipient.user.id,
            androidDeviceId
        );

        expect(windowsAfterAck).toHaveLength(0);
        expect(androidAfterWindowsAck).toHaveLength(1);

        // Android acknowledges. Now the message can be removed.
        await acknowledgeMessageDelivery(
            env.BLINQ_DB,
            saved.messageId,
            androidDeviceId,
            recipient.user.id
        );

        const androidAfterAck = await getPendingMessages(
            env.BLINQ_DB,
            recipient.user.id,
            androidDeviceId
        );

        expect(androidAfterAck).toHaveLength(0);

        const stored = await env.BLINQ_DB.prepare(
            "SELECT id FROM queued_messages WHERE id = ?"
        ).bind(saved.messageId).first();

        expect(stored).toBeNull();
    });
	
	
    it("delivers messages queued while the recipient has no active devices", async () => {
        const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

        const sender = await signUp(env.BLINQ_DB, {
            username: `sender_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        const recipient = await signUp(env.BLINQ_DB, {
            username: `recipient_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        expect(sender.ok).toBe(true);
        expect(recipient.ok).toBe(true);

        if (!sender.ok || !recipient.ok) return;

        // Revoke the recipient's only device.
        await env.BLINQ_DB.prepare(`
            UPDATE devices
            SET revoked_at = ?
            WHERE id = ?
              AND user_id = ?
        `).bind(
            new Date().toISOString(),
            recipient.deviceId,
            recipient.user.id
        ).run();

        // Send a message while the recipient has no active devices.
        const saved = await saveMessage(env.BLINQ_DB, {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "no-active-devices-test",
            kind: "text",
            body: "You should receive this after signing in!",
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        });

        expect(saved.ok).toBe(true);
        if (!saved.ok) return;

        // No delivery record should exist yet.
        const deliveriesBeforeSignIn = await env.BLINQ_DB.prepare(`
            SELECT message_id
            FROM message_deliveries
            WHERE message_id = ?
        `).bind(saved.messageId).all();

        expect(deliveriesBeforeSignIn.results).toHaveLength(0);

        // Register a new device by signing in.
        const newDeviceId = crypto.randomUUID();

        const newDevice = await signIn(
            env.BLINQ_DB,
            `recipient_${suffix}`,
            "TestPassword123!",
            {
                deviceId: newDeviceId,
                platform: "android"
            }
        );

        expect(newDevice.ok).toBe(true);
        if (!newDevice.ok) return;

        // The new device must receive the previously queued message.
        const pending = await getPendingMessages(
            env.BLINQ_DB,
            recipient.user.id,
            newDeviceId
        );

        expect(pending).toHaveLength(1);
        expect(pending[0].id).toBe(saved.messageId);
        expect(pending[0].body).toBe("You should receive this after signing in!");
    });


    it("counts messages without delivery records toward the queue limit", async () => {
        const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

        const sender = await signUp(env.BLINQ_DB, {
            username: `sender_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        const recipient = await signUp(env.BLINQ_DB, {
            username: `recipient_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        expect(sender.ok).toBe(true);
        expect(recipient.ok).toBe(true);

        if (!sender.ok || !recipient.ok) return;

        // Revoke the recipient's only device.
        await env.BLINQ_DB.prepare(`
            UPDATE devices
            SET revoked_at = ?
            WHERE id = ?
              AND user_id = ?
        `).bind(
            new Date().toISOString(),
            recipient.deviceId,
            recipient.user.id
        ).run();

        const firstInput = {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "no-device-queue-first",
            kind: "text" as const,
            body: "Queued without a device",
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        };

        // Queue 200 messages without any delivery records.
        for (let i = 0; i < 200; i++) {
            const saved = await saveMessage(env.BLINQ_DB, {
                ...firstInput,
                clientMessageId: crypto.randomUUID(),
                payloadHash: `no-device-queue-${i}`
            });

            expect(saved.ok).toBe(true);

            // Refresh the rate-limit window after 120 messages.
            if (i === 119) {
                await env.BLINQ_DB.prepare(`
                    UPDATE message_rate_limits
                    SET created_at = ?
                    WHERE user_id = ?
                `).bind(
                    new Date(Date.now() - 2 * 60 * 1000).toISOString(),
                    sender.user.id
                ).run();
            }
        }

        // The 201st message must be rejected.
        const overflow = await saveMessage(env.BLINQ_DB, {
            ...firstInput,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "no-device-queue-overflow",
            body: "This message should be rejected"
        });

        expect(overflow.ok).toBe(false);

        if (!overflow.ok) {
            expect(overflow.code).toBe("QUEUE_FULL");
        }

        const count = await env.BLINQ_DB.prepare(`
            SELECT COUNT(*) AS count
            FROM queued_messages
            WHERE to_user_id = ?
              AND kind = 'text'
        `).bind(recipient.user.id).first<{ count: number }>();

        expect(count?.count).toBe(200);
    });


    it("prevents duplicate messages when a client retries", async () => {
        const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

        const sender = await signUp(env.BLINQ_DB, {
            username: `sender_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        const recipient = await signUp(env.BLINQ_DB, {
            username: `recipient_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        expect(sender.ok).toBe(true);
        expect(recipient.ok).toBe(true);

        if (!sender.ok || !recipient.ok) return;

        const clientMessageId = crypto.randomUUID();

        const input = {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId,
            payloadHash: "same-payload",
            kind: "text" as const,
            body: "Retry test",
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        };

        const first = await saveMessage(env.BLINQ_DB, input);
        const retry = await saveMessage(env.BLINQ_DB, input);

        expect(first.ok).toBe(true);
        expect(retry.ok).toBe(true);

        if (!first.ok || !retry.ok) return;

        expect(retry.messageId).toBe(first.messageId);
        expect(retry.duplicate).toBe(true);

        const differentPayload = await saveMessage(
            env.BLINQ_DB,
            {
                ...input,
                payloadHash: "different-payload"
            }
        );

        expect(differentPayload.ok).toBe(false);

        if (!differentPayload.ok) {
            expect(differentPayload.code).toBe("MESSAGE_ID_REUSED");
        }

        const count = await env.BLINQ_DB.prepare(
            "SELECT COUNT(*) AS count FROM queued_messages WHERE id = ?"
        ).bind(first.messageId).first<{ count: number }>();

        expect(count?.count).toBe(1);
    });
	
	it("prevents another user's device from acknowledging a message", async () => {
    const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

    const sender = await signUp(env.BLINQ_DB, {
        username: `sender_${suffix}`,
        password: "TestPassword123!",
        deviceId: crypto.randomUUID()
    });

    const recipient = await signUp(env.BLINQ_DB, {
        username: `recipient_${suffix}`,
        password: "TestPassword123!",
        deviceId: crypto.randomUUID()
    });

    const attacker = await signUp(env.BLINQ_DB, {
        username: `attacker_${suffix}`,
        password: "TestPassword123!",
        deviceId: crypto.randomUUID()
    });

    expect(sender.ok).toBe(true);
    expect(recipient.ok).toBe(true);
    expect(attacker.ok).toBe(true);

    if (!sender.ok || !recipient.ok || !attacker.ok) return;

    const saved = await saveMessage(env.BLINQ_DB, {
        senderUserId: sender.user.id,
        recipientUserId: recipient.user.id,
        clientMessageId: crypto.randomUUID(),
        payloadHash: "ack-security-test",
        kind: "text",
        body: "This message belongs to the recipient",
        isHtml: false,
        fileName: "",
        mimeType: "",
        imageId: "",
        size: 0
    });

    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const unauthorizedAck = await acknowledgeMessageDelivery(
        env.BLINQ_DB,
        saved.messageId,
        attacker.deviceId,
        attacker.user.id
    );

    expect(unauthorizedAck).toBe(false);

    const pending = await getPendingMessages(
        env.BLINQ_DB,
        recipient.user.id,
        recipient.deviceId
    );

    expect(pending).toHaveLength(1);
    expect(pending[0].id).toBe(saved.messageId);
});
	
    it("enforces the 200-message queue limit while allowing valid retries", async () => {
        const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

        const sender = await signUp(env.BLINQ_DB, {
            username: `sender_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        const recipient = await signUp(env.BLINQ_DB, {
            username: `recipient_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        expect(sender.ok).toBe(true);
        expect(recipient.ok).toBe(true);

        if (!sender.ok || !recipient.ok) return;

        const firstInput = {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "queue-limit-first-message",
            kind: "text" as const,
            body: "First queued message",
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        };

        const first = await saveMessage(env.BLINQ_DB, firstInput);

        expect(first.ok).toBe(true);
        if (!first.ok) return;

        for (let i = 1; i < 200; i++) {
            const saved = await saveMessage(env.BLINQ_DB, {
                ...firstInput,
                clientMessageId: crypto.randomUUID(),
                payloadHash: `queue-limit-message-${i}`,
                body: `Queued message ${i}`
            });

            expect(saved.ok).toBe(true);
			
					if (i === 119) {
    await env.BLINQ_DB.prepare(`
        UPDATE message_rate_limits
        SET created_at = ?
        WHERE user_id = ?
    `).bind(
        new Date(Date.now() - 2 * 60 * 1000).toISOString(),
        sender.user.id
    ).run();
}
        }

        const overflow = await saveMessage(env.BLINQ_DB, {
            ...firstInput,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "queue-limit-overflow",
            body: "This message should be rejected"
        });

        expect(overflow.ok).toBe(false);

        if (!overflow.ok) {
            expect(overflow.code).toBe("QUEUE_FULL");
        }

        // A retry of an existing message must still succeed.
        const retry = await saveMessage(env.BLINQ_DB, firstInput);

        expect(retry.ok).toBe(true);

        if (retry.ok) {
            expect(retry.messageId).toBe(first.messageId);
            expect(retry.duplicate).toBe(true);
        }

        const count = await env.BLINQ_DB.prepare(`
            SELECT COUNT(*) AS count
            FROM queued_messages
            WHERE to_user_id = ?
              AND kind = 'text'
        `).bind(recipient.user.id).first<{ count: number }>();

        expect(count?.count).toBe(200);
    });


    it("enforces the 1 MiB UTF-8 text queue limit", async () => {
        const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

        const sender = await signUp(env.BLINQ_DB, {
            username: `sender_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        const recipient = await signUp(env.BLINQ_DB, {
            username: `recipient_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        expect(sender.ok).toBe(true);
        expect(recipient.ok).toBe(true);

        if (!sender.ok || !recipient.ok) return;

        // 262,144 emojis occupy exactly 1,048,576 UTF-8 bytes.
        const largeBody = "😀".repeat(262144);

        const firstInput = {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "utf8-limit-first-message",
            kind: "text" as const,
            body: largeBody,
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        };

        const first = await saveMessage(env.BLINQ_DB, firstInput);

        expect(first.ok).toBe(true);
        if (!first.ok) return;

        const overflow = await saveMessage(env.BLINQ_DB, {
            ...firstInput,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "utf8-limit-overflow",
            body: "x"
        });

        expect(overflow.ok).toBe(false);

        if (!overflow.ok) {
            expect(overflow.code).toBe("QUEUE_FULL");
        }

        const retry = await saveMessage(env.BLINQ_DB, firstInput);

        expect(retry.ok).toBe(true);

        if (retry.ok) {
            expect(retry.messageId).toBe(first.messageId);
            expect(retry.duplicate).toBe(true);
        }
    });

	
    it("does not let revoked devices block message cleanup", async () => {
        const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

        const sender = await signUp(env.BLINQ_DB, {
            username: `sender_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        const recipient = await signUp(env.BLINQ_DB, {
            username: `recipient_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID(),
            platform: "windows"
        });

        expect(sender.ok).toBe(true);
        expect(recipient.ok).toBe(true);

        if (!sender.ok || !recipient.ok) return;

        const windowsDeviceId = recipient.deviceId;
        const androidDeviceId = crypto.randomUUID();

        const android = await signIn(
            env.BLINQ_DB,
            `recipient_${suffix}`,
            "TestPassword123!",
            {
                deviceId: androidDeviceId,
                platform: "android"
            }
        );

        expect(android.ok).toBe(true);
        if (!android.ok) return;

        const saved = await saveMessage(env.BLINQ_DB, {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId: crypto.randomUUID(),
            payloadHash: "revoked-device-test",
            kind: "text",
            body: "Testing revoked device cleanup",
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        });

        expect(saved.ok).toBe(true);
        if (!saved.ok) return;

        // Revoke Android while its delivery is still pending.
        await env.BLINQ_DB.prepare(`
            UPDATE devices
            SET revoked_at = ?
            WHERE id = ?
              AND user_id = ?
        `).bind(
            new Date().toISOString(),
            androidDeviceId,
            recipient.user.id
        ).run();

        // Windows acknowledges the message.
        await acknowledgeMessageDelivery(
            env.BLINQ_DB,
            saved.messageId,
            windowsDeviceId,
            recipient.user.id
        );

        // The revoked Android delivery record must be removed.
        const remainingDeliveries = await env.BLINQ_DB.prepare(`
            SELECT device_id
            FROM message_deliveries
            WHERE message_id = ?
        `).bind(saved.messageId).all();

        expect(remainingDeliveries.results).toHaveLength(0);

        // The queued message must also be removed.
        const storedMessage = await env.BLINQ_DB.prepare(`
            SELECT id
            FROM queued_messages
            WHERE id = ?
        `).bind(saved.messageId).first();

        expect(storedMessage).toBeNull();
    });
	
	it("enforces the 120-message per-minute rate limit while allowing retries", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);

    const sender = await signUp(env.BLINQ_DB, {
        username: "rate_sender_" + suffix,
        password: "Password123!",
        deviceId: crypto.randomUUID()
    });

    const recipient = await signUp(env.BLINQ_DB, {
        username: "rate_recipient_" + suffix,
        password: "Password123!",
        deviceId: crypto.randomUUID()
    });

    expect(sender.ok).toBe(true);
    expect(recipient.ok).toBe(true);

    if (!sender.ok || !recipient.ok) return;

    const savedMessages = [];

    for (let i = 0; i < 120; i++) {
        const result = await saveMessage(env.BLINQ_DB, {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId: "rate-message-" + i,
            payloadHash: "rate-hash-" + i,
            kind: "text",
            body: "Message " + i,
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        });

        expect(result.ok).toBe(true);

        if (result.ok) {
            savedMessages.push(result);
        }
    }

    const rejected = await saveMessage(env.BLINQ_DB, {
        senderUserId: sender.user.id,
        recipientUserId: recipient.user.id,
        clientMessageId: "rate-message-120",
        payloadHash: "rate-hash-120",
        kind: "text",
        body: "Message 120",
        isHtml: false,
        fileName: "",
        mimeType: "",
        imageId: "",
        size: 0
    });

    expect(rejected).toMatchObject({
        ok: false,
        code: "RATE_LIMITED"
    });

    const retry = await saveMessage(env.BLINQ_DB, {
        senderUserId: sender.user.id,
        recipientUserId: recipient.user.id,
        clientMessageId: "rate-message-0",
        payloadHash: "rate-hash-0",
        kind: "text",
        body: "Message 0",
        isHtml: false,
        fileName: "",
        mimeType: "",
        imageId: "",
        size: 0
    });

    expect(retry).toMatchObject({
        ok: true,
        duplicate: true,
        messageId: savedMessages[0].messageId
    });
	
	await env.BLINQ_DB.prepare(`
    UPDATE message_rate_limits
    SET created_at = ?
    WHERE id = (
        SELECT id
        FROM message_rate_limits
        WHERE user_id = ?
        LIMIT 1
    )
`).bind(
    new Date(Date.now() - 61 * 1000).toISOString(),
    sender.user.id
).run();

const afterWindow = await saveMessage(env.BLINQ_DB, {
    senderUserId: sender.user.id,
    recipientUserId: recipient.user.id,
    clientMessageId: "rate-message-after-window",
    payloadHash: "rate-hash-after-window",
    kind: "text",
    body: "Message after rate limit window",
    isHtml: false,
    fileName: "",
    mimeType: "",
    imageId: "",
    size: 0
});

expect(afterWindow.ok).toBe(true);
});
	
    it("removes messages and idempotency records older than seven days", async () => {
        const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

        const sender = await signUp(env.BLINQ_DB, {
            username: `sender_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        const recipient = await signUp(env.BLINQ_DB, {
            username: `recipient_${suffix}`,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID()
        });

        expect(sender.ok).toBe(true);
        expect(recipient.ok).toBe(true);

        if (!sender.ok || !recipient.ok) return;

        const clientMessageId = crypto.randomUUID();

        const saved = await saveMessage(env.BLINQ_DB, {
            senderUserId: sender.user.id,
            recipientUserId: recipient.user.id,
            clientMessageId,
            payloadHash: "expiration-test",
            kind: "text",
            body: "This message will expire",
            isHtml: false,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        });

        expect(saved.ok).toBe(true);

        if (!saved.ok) return;

        const oldDate = new Date(
            Date.now() - 8 * 24 * 60 * 60 * 1000
        ).toISOString();

        await env.BLINQ_DB.batch([
            env.BLINQ_DB.prepare(`
                UPDATE queued_messages
                SET created_at = ?
                WHERE id = ?
            `).bind(oldDate, saved.messageId),

            env.BLINQ_DB.prepare(`
                UPDATE message_idempotency
                SET created_at = ?
                WHERE sender_user_id = ?
                  AND client_message_id = ?
            `).bind(oldDate, sender.user.id, clientMessageId)
        ]);

        await cleanupExpiredMessages(env.BLINQ_DB);

        const message = await env.BLINQ_DB.prepare(
            "SELECT id FROM queued_messages WHERE id = ?"
        ).bind(saved.messageId).first();

        const idempotency = await env.BLINQ_DB.prepare(`
            SELECT client_message_id
            FROM message_idempotency
            WHERE sender_user_id = ?
              AND client_message_id = ?
        `).bind(sender.user.id, clientMessageId).first();

        const deliveries = await env.BLINQ_DB.prepare(`
            SELECT message_id
            FROM message_deliveries
            WHERE message_id = ?
        `).bind(saved.messageId).first();

        expect(message).toBeNull();
        expect(idempotency).toBeNull();
        expect(deliveries).toBeNull();
    });

});
