
import { env } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { signUp } from "../src/auth/authentication";
import {
    updatePresence,
    updateUserProfile
} from "../src/presence/presence";

async function createUser() {
    const username =
        "presence_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);

    const result = await signUp(env.BLINQ_DB, {
        username,
        password: "TestPassword123!",
        displayName: "Presence Test User",
        deviceId: crypto.randomUUID(),
        platform: "windows"
    });

    if (!result.ok) {
        throw new Error("Could not create test user: " + result.message);
    }

    return result.user;
}

describe("Presence service", () => {
    it("updates a user's selected presence status", async () => {
        const user = await createUser();

        const result = await updatePresence(
            env.BLINQ_DB,
            user.id,
            "Away"
        );

        expect(result).toEqual({
            success: true,
            status: "Away"
        });

        const updatedUser = await env.BLINQ_DB.prepare(
            "SELECT status FROM users WHERE id = ?"
        )
            .bind(user.id)
            .first<{ status: string }>();

        expect(updatedUser?.status).toBe("Away");
    });

    it("accepts all supported presence statuses", async () => {
        const user = await createUser();

        const statuses = [
            "Online",
            "Away",
            "Busy",
            "Do Not Disturb",
            "Invisible"
        ];

        for (const status of statuses) {
            const result = await updatePresence(
                env.BLINQ_DB,
                user.id,
                status
            );

            expect(result.success).toBe(true);
            expect(result.status).toBe(status);
        }
    });

    it("accepts custom presence statuses", async () => {
        const user = await createUser();

        const result = await updatePresence(
            env.BLINQ_DB,
            user.id,
            "Working on something"
        );

        expect(result).toEqual({
            success: true,
            status: "Working on something"
        });
    });

    it("normalizes empty and Offline statuses to Available", async () => {
        const user = await createUser();

        const emptyResult = await updatePresence(
            env.BLINQ_DB,
            user.id,
            ""
        );

        expect(emptyResult.status).toBe("Available");

        const offlineResult = await updatePresence(
            env.BLINQ_DB,
            user.id,
            "Offline"
        );

        expect(offlineResult.status).toBe("Available");
    });

    it("updates profile fields using the original server rules", async () => {
        const user = await createUser();

        const result = await updateUserProfile(
            env.BLINQ_DB,
            user.id,
            {
                status: "Working",
                personalMessage: "Hello everyone!",
                displayName: "  New Display Name  ",
                avatar: "avatar-data",
                themeColor: "#12AbCd",
                searchable: false
            }
        );

        expect(result.success).toBe(true);

        const updatedUser = await env.BLINQ_DB.prepare(`
            SELECT status, personal_message, display_name,
                   avatar, theme_color, searchable
            FROM users
            WHERE id = ?
        `)
            .bind(user.id)
            .first<{
                status: string;
                personal_message: string;
                display_name: string;
                avatar: string;
                theme_color: string;
                searchable: number;
            }>();

        expect(updatedUser).toEqual({
            status: "Working",
            personal_message: "Hello everyone!",
            display_name: "New Display Name",
            avatar: "avatar-data",
            theme_color: "#12AbCd",
            searchable: 0
        });
    });

    it("rejects updates for nonexistent users", async () => {
        const result = await updatePresence(
            env.BLINQ_DB,
            "missing-user",
            "Away"
        );

        expect(result).toEqual({
            success: false,
            error: "User not found."
        });
    });
});
