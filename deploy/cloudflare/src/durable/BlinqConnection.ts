
interface ConnectionEnv {
    BLINQ_CONNECTION: DurableObjectNamespace;
    BLINQ_DB: D1Database;
}

interface ConnectionAttachment {
    userId: string;
    deviceId: string;
}

import {
    areContacts,
    resolveRecipient,
    saveMessage,
    getPendingMessages,
    acknowledgeMessageDelivery
} from "../messaging/repository";

import {
    validateIncomingMessage
} from "../messaging/validation";

import {
    getPublicUserById
} from "../auth/users";

import {
    getContacts
} from "../contacts/contacts";

import {
    updateUserProfile
} from "../presence/presence";

async function createTextPayloadHash(
    recipientUserId: string,
    body: string,
    isHtml: boolean
): Promise<string> {
    const payload = JSON.stringify({
        kind: "text",
        recipientUserId,
        body,
        isHtml
    });

    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(payload)
    );

    return Array.from(new Uint8Array(digest))
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}

function getEffectivePublicUser(user: Awaited<ReturnType<typeof getPublicUserById>>) {
    if (!user) {
        return null;
    }

    return {
        ...user,
        status: user.status.toLowerCase() === "invisible"
            ? "Offline"
            : user.status
    };
}

export class BlinqConnection {
    private state: DurableObjectState;
	private env: ConnectionEnv;

	constructor(state: DurableObjectState, env: ConnectionEnv) {
		this.state = state;
		this.env = env;
	}

    async fetch(request: Request): Promise<Response> {
		
		        // Internal message delivery from another account's Durable Object.
        const url = new URL(request.url);

        if (
            url.pathname === "/deliver" &&
            request.method === "POST"
        ) {
            let event: unknown;

            try {
                event = await request.json();
            } catch {
                return Response.json({
                    ok: false,
                    code: "INVALID_EVENT"
                }, {
                    status: 400
                });
            }

            if (
    typeof event !== "object" ||
    event === null ||
    !("targetUserId" in event) ||
    !("event" in event)
) {
    return Response.json({
        ok: false,
        code: "INVALID_EVENT"
    }, {
        status: 400
    });
}

const delivery = event as {
    targetUserId: unknown;
    event: unknown;
};

// Verify that this delivery targets this account's Durable Object.
if (
    typeof this.state.id.name !== "string" ||
    delivery.targetUserId !== this.state.id.name
) {
    return Response.json({
        ok: false,
        code: "RECIPIENT_MISMATCH"
    }, {
        status: 403
    });
}

if (
    typeof delivery.event !== "object" ||
    delivery.event === null ||
    !("type" in delivery.event) ||
    (
        delivery.event.type !== "message" &&
        delivery.event.type !== "presence"
    )
) {
    return Response.json({
        ok: false,
        code: "INVALID_EVENT"
    }, {
        status: 400
    });
}

const payload = JSON.stringify(delivery.event);
            const sockets = this.state.getWebSockets();

            for (const socket of sockets) {
                socket.send(payload);
            }

            return Response.json({
                ok: true,
                deliveredTo: sockets.length
            });
        }
		
        if (
            request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
        ) {
            return new Response("WebSocket upgrade required", {
                status: 426
            });
        }

        // These identity headers are supplied by the authenticated Worker.
        const userId = request.headers.get(
            "X-Blinq-Authenticated-User"
        );

        const deviceId = request.headers.get(
            "X-Blinq-Authenticated-Device"
        );

        if (!userId || !deviceId) {
            return Response.json({
                ok: false,
                code: "UNAUTHORIZED",
                message: "Authenticated identity is missing."
            }, {
                status: 401
            });
        }

        const pair = new WebSocketPair();
        const client = pair[0];
        const server = pair[1];

        this.state.acceptWebSocket(server);

        // Persist identity across WebSocket Hibernation.
        const attachment: ConnectionAttachment = {
            userId,
            deviceId
        };

        server.serializeAttachment(attachment);

        server.send(JSON.stringify({
    type: "connected",
    service: "Blinq Messenger"
}));

await this.deliverPendingMessages(server, attachment);

await this.broadcastPresence(userId);

        return new Response(null, {
            status: 101,
            webSocket: client
        });
    }
	
	private async handleTextMessage(
    socket: WebSocket,
    attachment: ConnectionAttachment,
    data: unknown
): Promise<void> {
    const validation = validateIncomingMessage(data);

    if (!validation.ok) {
        socket.send(JSON.stringify({
            type: "error",
            code: validation.code,
            message: validation.message
        }));
        return;
    }

    if (validation.message.type !== "message") {
        socket.send(JSON.stringify({
            type: "error",
            code: "UNSUPPORTED_MESSAGE",
            message: "Only text messages are supported here."
        }));
        return;
    }

    const recipient = await resolveRecipient(
        this.env.BLINQ_DB,
        validation.message.to
    );

    if (!recipient) {
        socket.send(JSON.stringify({
            type: "messageSent",
            ok: false,
            code: "USER_NOT_FOUND",
            message: "Recipient not found."
        }));
        return;
    }

    const accepted = await areContacts(
        this.env.BLINQ_DB,
        attachment.userId,
        recipient.id
    );

    if (!accepted) {
        socket.send(JSON.stringify({
            type: "messageSent",
            ok: false,
            code: "NOT_CONTACT",
            message: "You can only message accepted contacts."
        }));
        return;
    }

    const payloadHash = await createTextPayloadHash(
        recipient.id,
        validation.message.body,
        validation.message.isHtml === true
    );

    const saved = await saveMessage(
        this.env.BLINQ_DB,
        {
            senderUserId: attachment.userId,
            recipientUserId: recipient.id,
            clientMessageId: validation.message.clientMessageId,
            payloadHash,
            kind: "text",
            body: validation.message.body,
            isHtml: validation.message.isHtml === true,
            fileName: "",
            mimeType: "",
            imageId: "",
            size: 0
        }
    );

    if (!saved.ok) {
        socket.send(JSON.stringify({
            type: "messageSent",
            ok: false,
            code: saved.code,
            message: saved.message
        }));
        return;
    }

    const sender = await getPublicUserById(
        this.env.BLINQ_DB,
        attachment.userId
    );

    if (!sender) {
        socket.send(JSON.stringify({
            type: "error",
            code: "SENDER_NOT_FOUND",
            message: "Sender account not found."
        }));
        return;
    }

    const storedMessage = {
        id: saved.messageId,
        kind: "message",
        from: sender.blinqId,
		to: recipient.username + "@blinqm.net",
        body: validation.message.body,
        isHtml: validation.message.isHtml === true,
        createdAt: saved.createdAt
    };

    const deliveryEvent = {
        type: "message",
        message: storedMessage,
        fromUser: sender
    };
	
	// A retry must not notify the recipient a second time.
if (saved.duplicate) {
    socket.send(JSON.stringify({
        type: "messageSent",
        ok: true,
        messageId: saved.messageId,
        duplicate: true
    }));
    return;
}

    // Forward the message to the recipient's account Durable Object.
    const recipientId = this.env.BLINQ_CONNECTION.idFromName(recipient.id);
    const recipientConnection = this.env.BLINQ_CONNECTION.get(recipientId);

    await recipientConnection.fetch(
        new Request("https://internal/deliver", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
    targetUserId: recipient.id,
    event: deliveryEvent
})
        })
    );

    // Confirm successful persistence to the sending device.
    socket.send(JSON.stringify({
        type: "messageSent",
        ok: true,
        messageId: saved.messageId,
        duplicate: saved.duplicate
    }));

    // Keep the sender's other devices synchronized.
    for (const client of this.state.getWebSockets()) {
        if (client !== socket) {
            client.send(JSON.stringify(deliveryEvent));
        }
    }
}

private async handleMessageAcknowledgment(
    socket: WebSocket,
    attachment: ConnectionAttachment,
    data: unknown
): Promise<void> {
    if (typeof data !== "object" || data === null) {
        return;
    }

    const input = data as Record<string, unknown>;
    const messageId = input.messageId;

    if (
        typeof messageId !== "string" ||
        messageId.length === 0 ||
        messageId.length > 128
    ) {
        socket.send(JSON.stringify({
            type: "error",
            code: "INVALID_ACKNOWLEDGMENT",
            message: "A valid message ID is required."
        }));
        return;
    }

    try {
        const acknowledged = await acknowledgeMessageDelivery(
            this.env.BLINQ_DB,
            messageId,
            attachment.deviceId,
            attachment.userId
        );

        socket.send(JSON.stringify({
            type: "messageAcknowledged",
            messageId,
            ok: acknowledged
        }));
    } catch {
        socket.send(JSON.stringify({
            type: "error",
            code: "ACKNOWLEDGMENT_FAILED",
            message: "Unable to acknowledge message delivery."
        }));
    }
}

private async deliverPendingMessages(
    socket: WebSocket,
    attachment: ConnectionAttachment
): Promise<void> {
    try {
        const pendingMessages = await getPendingMessages(
            this.env.BLINQ_DB,
            attachment.userId,
            attachment.deviceId
        );

        if (pendingMessages.length === 0) {
            return;
        }

        const recipient = await getPublicUserById(
            this.env.BLINQ_DB,
            attachment.userId
        );

        if (!recipient) {
            return;
        }

        for (const pending of pendingMessages) {
            if (socket.readyState !== WebSocket.OPEN) {
                return;
            }

            // Image delivery will be implemented in the image
            // messaging phase. For now, handle text messages.
            if (pending.kind !== "text") {
                continue;
            }

            const sender = await getPublicUserById(
                this.env.BLINQ_DB,
                pending.fromUserId
            );

            if (!sender) {
                continue;
            }

            socket.send(JSON.stringify({
                type: "message",
                message: {
                    id: pending.id,
                    kind: "message",
                    from: sender.blinqId,
                    to: recipient.blinqId,
                    body: pending.body,
                    isHtml: pending.isHtml,
                    createdAt: pending.createdAt
                },
                fromUser: sender
            }));
        }
    } catch {
        if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({
                type: "error",
                code: "PENDING_MESSAGES_FAILED",
                message: "Unable to retrieve pending messages."
            }));
        }
    }
}

private async broadcastPresence(userId: string): Promise<void> {
    const user = await getPublicUserById(
        this.env.BLINQ_DB,
        userId
    );

    if (!user) {
        return;
    }

    const isConnected = this.state.getWebSockets().some(
        socket => socket.readyState === WebSocket.OPEN
    );

    const effectiveUser = {
        ...user,
        status: !isConnected || user.status.toLowerCase() === "invisible"
            ? "Offline"
            : user.status
    };

    const contacts = await getContacts(
        this.env.BLINQ_DB,
        userId
    );

    for (const contact of contacts) {
        const contactId = this.env.BLINQ_CONNECTION.idFromName(
            contact.id
        );

        const contactConnection = this.env.BLINQ_CONNECTION.get(
            contactId
        );

        await contactConnection.fetch(
            new Request("https://internal/deliver", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    targetUserId: contact.id,
                    event: {
                        type: "presence",
                        user: effectiveUser
                    }
                })
            })
        );
    }
}

    private async handlePresenceUpdate(
        socket: WebSocket,
        attachment: ConnectionAttachment,
        data: unknown
    ): Promise<void> {
        if (typeof data !== "object" || data === null) {
            return;
        }

        const input = data as Record<string, unknown>;

        const result = await updateUserProfile(
            this.env.BLINQ_DB,
            attachment.userId,
            {
                status: typeof input.status === "string"
                    ? input.status
                    : undefined,
                personalMessage: input.personalMessage,
                displayName: input.displayName,
                avatar: input.avatar,
                themeColor: input.themeColor,
                searchable: input.searchable
            }
        );

        if (!result.success) {
            socket.send(JSON.stringify({
                type: "error",
                code: "PRESENCE_UPDATE_FAILED",
                message: result.error
            }));
            return;
        }

        const user = await getPublicUserById(
            this.env.BLINQ_DB,
            attachment.userId
        );

        if (!user) {
            return;
        }

        socket.send(JSON.stringify({
            type: "presenceSet",
            user
        }));

        const effectiveUser = getEffectivePublicUser(user);

        if (!effectiveUser) {
            return;
        }

        const contacts = await getContacts(
            this.env.BLINQ_DB,
            attachment.userId
        );

        for (const contact of contacts) {
            const contactId = this.env.BLINQ_CONNECTION.idFromName(
                contact.id
            );

            const contactConnection = this.env.BLINQ_CONNECTION.get(
                contactId
            );

            await contactConnection.fetch(
                new Request("https://internal/deliver", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        targetUserId: contact.id,
                        event: {
                            type: "presence",
                            user: effectiveUser
                        }
                    })
                })
            );
        }
    }

    
    async webSocketMessage(
        socket: WebSocket,
        message: string | ArrayBuffer
    ): Promise<void> {
        if (typeof message !== "string") {
            return;
        }

        let data: unknown;

        try {
            data = JSON.parse(message);
        } catch {
            socket.send(JSON.stringify({
                type: "error",
                message: "Invalid JSON"
            }));
            return;
        }

        const attachment = socket.deserializeAttachment() as ConnectionAttachment | null;

        if (!attachment || !attachment.userId || !attachment.deviceId) {
            socket.close(1008, "Authentication required");
            return;
        }

        if (typeof data !== "object" || data === null || !("type" in data)) {
            socket.send(JSON.stringify({
                type: "error",
                code: "INVALID_EVENT",
                message: "Invalid event."
            }));
            return;
        }

        const event = data as Record<string, unknown>;

        if (event.type === "message") {
    await this.handleTextMessage(socket, attachment, data);
    return;
}

if (event.type === "messageAcknowledgment") {
    await this.handleMessageAcknowledgment(
        socket,
        attachment,
        data
    );
    return;
}

if (event.type === "setPresence") {
            await this.handlePresenceUpdate(socket, attachment, event);
            return;
        }

        socket.send(JSON.stringify({
            type: "error",
            code: "UNSUPPORTED_EVENT",
            message: "Unsupported event type."
        }));
    }

async webSocketClose(
    socket: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean
): Promise<void> {
    const attachment =
        socket.deserializeAttachment() as ConnectionAttachment | null;

    if (!attachment || !attachment.userId) {
        return;
    }

    await this.broadcastPresence(attachment.userId);
}
}
