import { MESSAGE_LIMITS } from "./types";

export interface ImageValidationSuccess {
    ok: true;
    bytes: Uint8Array;
    size: number;
}

export interface ImageValidationFailure {
    ok: false;
    code: string;
    message: string;
}

export type ImageValidationResult =
    | ImageValidationSuccess
    | ImageValidationFailure;

function failure(message: string): ImageValidationFailure {
    return {
        ok: false,
        code: "invalid_image",
        message
    };
}

function matchesSignature(
    bytes: Uint8Array,
    mimeType: string
): boolean {
    switch (mimeType) {
        case "image/png":
            return (
                bytes.length >= 8 &&
                bytes[0] === 0x89 &&
                bytes[1] === 0x50 &&
                bytes[2] === 0x4E &&
                bytes[3] === 0x47 &&
                bytes[4] === 0x0D &&
                bytes[5] === 0x0A &&
                bytes[6] === 0x1A &&
                bytes[7] === 0x0A
            );

        case "image/jpeg":
            return (
                bytes.length >= 3 &&
                bytes[0] === 0xFF &&
                bytes[1] === 0xD8 &&
                bytes[2] === 0xFF
            );

        case "image/gif":
            return (
                bytes.length >= 6 &&
                String.fromCharCode(...bytes.slice(0, 6)) === "GIF87a" ||
                bytes.length >= 6 &&
                String.fromCharCode(...bytes.slice(0, 6)) === "GIF89a"
            );

        case "image/webp":
            return (
                bytes.length >= 12 &&
                String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
                String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
            );

        case "image/bmp":
            return (
                bytes.length >= 2 &&
                bytes[0] === 0x42 &&
                bytes[1] === 0x4D
            );

        default:
            return false;
    }
}

export function validateImageData(
    base64Data: string,
    mimeType: string
): ImageValidationResult {
    if (!base64Data || typeof base64Data !== "string") {
        return failure("Image data is missing.");
    }

    if (base64Data.length % 4 !== 0) {
        return failure("Invalid Base64 image data.");
    }

    const padding = base64Data.endsWith("==")
        ? 2
        : base64Data.endsWith("=")
            ? 1
            : 0;

    const estimatedSize =
        (base64Data.length / 4) * 3 - padding;

    if (
        estimatedSize <= 0 ||
        estimatedSize > MESSAGE_LIMITS.imageSize
    ) {
        return failure("Image exceeds the 5 MB limit.");
    }

    let binary: string;

    try {
        binary = atob(base64Data);
    } catch {
        return failure("Unable to decode image data.");
    }

    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }

    if (!matchesSignature(bytes, mimeType)) {
        return failure(
            "Image content does not match its declared format."
        );
    }

    return {
        ok: true,
        bytes,
        size: bytes.length
    };
}