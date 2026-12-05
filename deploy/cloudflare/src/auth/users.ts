
export interface User {
    id: string;
    username: string;
    display_name: string;
    password_salt: string;
    password_hash: string;
    status: string;
    personal_message: string;
    avatar: string;
    theme_color: string;
    searchable: number;
    email: string;
    created_at: string;
    last_seen_at: string;
}

export async function getUserByUsername(
    db: D1Database,
    username: string
): Promise<User | null> {
    const normalizedUsername = username.trim().toLowerCase();

    const user = await db
        .prepare(
            `SELECT id, username, display_name, password_salt,
                    password_hash, status, personal_message, avatar,
                    theme_color, searchable, email, created_at, last_seen_at
             FROM users
             WHERE username = ?
             LIMIT 1`
        )
        .bind(normalizedUsername)
        .first<User>();

    return user ?? null;
}

export async function getUserById(
    db: D1Database,
    userId: string
): Promise<User | null> {
    const user = await db
        .prepare(
            `SELECT id, username, display_name, password_salt,
                    password_hash, status, personal_message, avatar,
                    theme_color, searchable, email, created_at, last_seen_at
             FROM users
             WHERE id = ?
             LIMIT 1`
        )
        .bind(userId)
        .first<User>();

    return user ?? null;
}

export interface PublicUser {
    id: string;
    username: string;
    blinqId: string;
    displayName: string;
    status: string;
    personalMessage: string;
    avatar: string;
    themeColor: string;
    searchable: boolean;
    lastSeenAt: string;
}

export async function getPublicUserById(
    db: D1Database,
    userId: string
): Promise<PublicUser | null> {
    const user = await db.prepare(`
        SELECT
            id,
            username,
            display_name,
            status,
            personal_message,
            avatar,
            theme_color,
            searchable,
            last_seen_at
        FROM users
        WHERE id = ?
        LIMIT 1
    `)
        .bind(userId)
        .first<{
            id: string;
            username: string;
            display_name: string;
            status: string;
            personal_message: string;
            avatar: string;
            theme_color: string;
            searchable: number;
            last_seen_at: string;
        }>();

    if (!user) {
        return null;
    }

    return {
        id: user.id,
        username: user.username,
        blinqId: `${user.username}@blinqm.net`,
        displayName: user.display_name,
        status: user.status,
        personalMessage: user.personal_message,
        avatar: user.avatar,
        themeColor: user.theme_color,
        searchable: user.searchable === 1,
        lastSeenAt: user.last_seen_at
    };
}
