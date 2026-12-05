import { getUserById } from "../auth/users";

export interface PresenceUpdateInput {
    status?: string;
    personalMessage?: unknown;
    displayName?: unknown;
    avatar?: unknown;
    themeColor?: unknown;
    searchable?: unknown;
}

export interface PresenceUpdateResult {
    success: boolean;
    status?: string;
    error?: string;
}

function normalizeStatus(value: string): string {
    const status = String(value || "")
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 40);

    if (!status || status.toLowerCase() === "offline") {
        return "Available";
    }

    return status;
}

export async function updatePresence(
    db: D1Database,
    userId: string,
    requestedStatus: string
): Promise<PresenceUpdateResult> {
    return updateUserProfile(db, userId, {
        status: requestedStatus
    });
}

export async function updateUserProfile(
    db: D1Database,
    userId: string,
    input: PresenceUpdateInput
): Promise<PresenceUpdateResult> {
    const user = await getUserById(db, userId);

    if (!user) {
        return {
            success: false,
            error: "User not found."
        };
    }

    const status = normalizeStatus(input.status || "");

    let personalMessage = String(input.personalMessage || "")
        .slice(0, 140);

    let displayName = user.display_name;
    let avatar = user.avatar;
    let themeColor = user.theme_color;
    let searchable = user.searchable === 1 ? 1 : 0;

    if (typeof input.displayName === "string") {
        const value = input.displayName.trim().slice(0, 60);

        if (value) {
            displayName = value;
        }
    }

    if (typeof input.avatar === "string") {
        avatar = input.avatar.slice(0, 300000);
    }

    if (typeof input.themeColor === "string") {
        const value = input.themeColor.trim().slice(0, 24);

        if (/^#[0-9a-fA-F]{6}$/.test(value)) {
            themeColor = value;
        }
    }

    if (typeof input.searchable === "boolean") {
        searchable = input.searchable ? 1 : 0;
    }

    await db.prepare(`
        UPDATE users
        SET status = ?,
            personal_message = ?,
            display_name = ?,
            avatar = ?,
            theme_color = ?,
            searchable = ?,
            last_seen_at = ?
        WHERE id = ?
    `)
        .bind(
            status,
            personalMessage,
            displayName,
            avatar,
            themeColor,
            searchable,
            new Date().toISOString(),
            userId
        )
        .run();

    return {
        success: true,
        status
    };
}