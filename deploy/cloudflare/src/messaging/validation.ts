import {
    MESSAGE_LIMITS,
    type IncomingMessage,
    type MessageFailure
} from "./types";

const ALLOWED_IMAGE_TYPES = new Set([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/bmp"
]);

export type ValidationResult =
    | {
        ok: true;
        message: IncomingMessage;
    }
    | MessageFailure;

function invalid(message: string): MessageFailure {
    return {
        ok: false,
        code: "invalid_message",
        message
    };
}

function isObject(
    value: unknown
): value is Record<string, unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
    );
}

function isValidClientMessageId(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value.length > 0 &&
        value.length <= MESSAGE_LIMITS.clientMessageIdLength &&
        /^[a-zA-Z0-9._:-]+$/.test(value)
    );
}

function isValidRecipient(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value.trim().length > 0 &&
        value.length <= 128
    );
}

function validateTextMessage(
    data: Record<string, unknown>
): ValidationResult {
    if (!isValidRecipient(data.to)) {
        return invalid("Invalid recipient.");
    }

    if (!isValidClientMessageId(data.clientMessageId)) {
        return invalid("Invalid client message ID.");
    }

    if (
        typeof data.body !== "string" ||
        data.body.length === 0 ||
        data.body.length > MESSAGE_LIMITS.textLength
    ) {
        return invalid("Message must contain between 1 and 4000 characters.");
    }

    if (
        data.isHtml !== undefined &&
        typeof data.isHtml !== "boolean"
    ) {
        return invalid("Invalid HTML flag.");
    }

    return {
        ok: true,
        message: {
            type: "message",
            to: data.to,
            body: data.body,
            isHtml: data.isHtml === true,
            clientMessageId: data.clientMessageId
        }
    };
}

function validateImageMessage(
    data: Record<string, unknown>
): ValidationResult {
    if (!isValidRecipient(data.to)) {
        return invalid("Invalid recipient.");
    }

    if (!isValidClientMessageId(data.clientMessageId)) {
        return invalid("Invalid client message ID.");
    }

    if (
        typeof data.fileName !== "string" ||
        data.fileName.trim().length === 0 ||
        data.fileName.length > MESSAGE_LIMITS.fileNameLength
    ) {
        return invalid("Invalid image file name.");
    }

    if (
        typeof data.mimeType !== "string" ||
        !ALLOWED_IMAGE_TYPES.has(data.mimeType.toLowerCase())
    ) {
        return invalid("Unsupported image format.");
    }

    if (typeof data.data !== "string" || data.data.length === 0) {
        return invalid("Image data is missing.");
    }

    // Reject malformed Base64 before calculating its decoded size.
    if (
        data.data.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data.data)
    ) {
        return invalid("Invalid image data.");
    }

    const padding = data.data.endsWith("==")
        ? 2
        : data.data.endsWith("=")
            ? 1
            : 0;

    const decodedSize = (data.data.length / 4) * 3 - padding;

    if (
        decodedSize <= 0 ||
        decodedSize > MESSAGE_LIMITS.imageSize
    ) {
        return invalid("Image exceeds the 5 MB limit.");
    }

    return {
        ok: true,
        message: {
            type: "imageMessage",
            to: data.to,
            fileName: data.fileName,
            mimeType: data.mimeType.toLowerCase(),
            data: data.data,
            clientMessageId: data.clientMessageId
        }
    };
}

export function validateIncomingMessage(
    value: unknown
): ValidationResult {
    if (!isObject(value)) {
        return invalid("Invalid message payload.");
    }

    switch (value.type) {
        case "message":
            return validateTextMessage(value);

        case "imageMessage":
            return validateImageMessage(value);

        default:
            return invalid("Unsupported message type.");
    }
}