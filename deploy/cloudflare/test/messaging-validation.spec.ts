import { describe, expect, it } from "vitest";
import { validateIncomingMessage } from "../src/messaging/validation";
import { validateImageData } from "../src/messaging/image-validation";

describe("Messaging validation", () => {
    it("accepts a valid text message", () => {
        const result = validateIncomingMessage({
            type: "message",
            to: "u2",
            body: "Hello!",
            isHtml: false,
            clientMessageId: "message-123"
        });

        expect(result.ok).toBe(true);
    });

    it("rejects text messages exceeding 4000 characters", () => {
        const result = validateIncomingMessage({
            type: "message",
            to: "u2",
            body: "A".repeat(4001),
            clientMessageId: "message-123"
        });

        expect(result.ok).toBe(false);
    });

    it("rejects missing client message IDs", () => {
        const result = validateIncomingMessage({
            type: "message",
            to: "u2",
            body: "Hello!"
        });

        expect(result.ok).toBe(false);
    });

    it("rejects unsupported image formats", () => {
        const result = validateIncomingMessage({
            type: "imageMessage",
            to: "u2",
            fileName: "photo.svg",
            mimeType: "image/svg+xml",
            data: "AAAA",
            clientMessageId: "image-123"
        });

        expect(result.ok).toBe(false);
    });
});

describe("Image binary validation", () => {
    it("accepts a genuine PNG signature", () => {
        const bytes = new Uint8Array([
            0x89, 0x50, 0x4E, 0x47,
            0x0D, 0x0A, 0x1A, 0x0A
        ]);

        const base64 = btoa(
            String.fromCharCode(...bytes)
        );

        const result = validateImageData(
            base64,
            "image/png"
        );

        expect(result.ok).toBe(true);

        if (result.ok) {
            expect(result.size).toBe(8);
        }
    });

    it("rejects a PNG with a fake binary signature", () => {
        const bytes = new Uint8Array([
            0x00, 0x01, 0x02, 0x03
        ]);

        const base64 = btoa(
            String.fromCharCode(...bytes)
        );

        const result = validateImageData(
            base64,
            "image/png"
        );

        expect(result.ok).toBe(false);
    });

    it("rejects malformed Base64", () => {
        const result = validateImageData(
            "not-valid-base64!",
            "image/png"
        );

        expect(result.ok).toBe(false);
    });
});