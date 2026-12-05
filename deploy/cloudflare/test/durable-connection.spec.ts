
import { env } from "cloudflare:test";
import { describe, it, expect } from "vitest";

describe("BlinqConnection internal delivery security", () => {
    it("rejects delivery addressed to a different account", async () => {
        const recipientId = "recipient-account";
        const wrongTargetId = "different-account";

        const id = env.BLINQ_CONNECTION.idFromName(recipientId);
        const connection = env.BLINQ_CONNECTION.get(id);

        const response = await connection.fetch(
            new Request("https://internal/deliver", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    targetUserId: wrongTargetId,
                    event: {
                        type: "message"
                    }
                })
            })
        );

        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
            ok: false,
            code: "RECIPIENT_MISMATCH"
        });
    });

    it("accepts message delivery addressed to the correct account", async () => {
        const recipientId = "correct-recipient-account";

        const id = env.BLINQ_CONNECTION.idFromName(recipientId);
        const connection = env.BLINQ_CONNECTION.get(id);

        const response = await connection.fetch(
            new Request("https://internal/deliver", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    targetUserId: recipientId,
                    event: {
                        type: "message",
                        message: {
                            id: "test-message-1"
                        }
                    }
                })
            })
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            ok: true,
            deliveredTo: 0
        });
    });

    it("accepts presence delivery addressed to the correct account", async () => {
        const recipientId = "presence-recipient-account";

        const id = env.BLINQ_CONNECTION.idFromName(recipientId);
        const connection = env.BLINQ_CONNECTION.get(id);

        const response = await connection.fetch(
            new Request("https://internal/deliver", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    targetUserId: recipientId,
                    event: {
                        type: "presence",
                        user: {
                            id: "user-123",
                            status: "Away"
                        }
                    }
                })
            })
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            ok: true,
            deliveredTo: 0
        });
    });
});
