export type MessageKind = "text" | "image";

export interface AuthenticatedDevice {
    userId: string;
    deviceId: string;
}

export interface TextMessageInput {
    type: "message";
    to: string;
    body: string;
    isHtml?: boolean;
    clientMessageId: string;
}

export interface ImageMessageInput {
    type: "imageMessage";
    to: string;
    fileName: string;
    mimeType: string;
    data: string;
    clientMessageId: string;
}

export type IncomingMessage =
    | TextMessageInput
    | ImageMessageInput;

export interface StoredMessage {
    id: string;
    fromUserId: string;
    toUserId: string;
    kind: MessageKind;
    body: string;
    isHtml: boolean;
    fileName: string;
    mimeType: string;
    imageId: string;
    size: number;
    createdAt: string;
}

export interface MessageSuccess {
    ok: true;
    messageId: string;
    duplicate: boolean;
}

export interface MessageFailure {
    ok: false;
    code: string;
    message: string;
}

export type MessageResult =
    | MessageSuccess
    | MessageFailure;

export const MESSAGE_LIMITS = {
    textLength: 4000,
    imageSize: 5 * 1024 * 1024,
    clientMessageIdLength: 128,
    fileNameLength: 255
} as const;