
import { hashPassword, verifyPassword } from "./password";
import { getUserByUsername, getUserById, type User } from "./users";

const DOMAIN = "blinqm.net";

export interface DeviceInput {
    deviceId?: string;
    platform?: string;
    deviceName?: string;
}

export interface AuthInput extends DeviceInput {
    username: string;
    password: string;
    displayName?: string;
    email?: string;
}

export interface AuthSuccess {
    ok: true;
    user: User;
    token: string;
    deviceId: string;
}

export interface AuthFailure {
    ok: false;
    code: string;
    message: string;
}

export type AuthResult = AuthSuccess | AuthFailure;

function failure(code: string, message: string): AuthFailure {
    return { ok: false, code, message };
}

function normalizeUsername(value: string): string {
    let username = String(value || "").trim().toLowerCase();

    if (username.endsWith(`@${DOMAIN}`)) {
        username = username.slice(0, -DOMAIN.length - 1);
    }

    return username;
}

function normalizeEmail(value: string): string {
    return String(value || "").trim().toLowerCase().slice(0, 254);
}

function isValidEmail(email: string): boolean {
    return email.length <= 254 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function createToken(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    let binary = "";

    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }

    return btoa(binary)
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

function resolveDevice(input: DeviceInput = {}) {
    const deviceId = String(input.deviceId || "").trim();

    return {
        id: deviceId || crypto.randomUUID(),
        platform: String(input.platform || "unknown")
            .trim().toLowerCase().slice(0, 20) || "unknown",
        deviceName: String(input.deviceName || "")
            .trim().slice(0, 80)
    };
}

async function registerDevice(
    db: D1Database,
    userId: string,
    input: DeviceInput = {}
): Promise<string> {
    const device = resolveDevice(input);
    const timestamp = new Date().toISOString();

    if (
        device.id.length > 128 ||
        !/^[a-zA-Z0-9._:-]+$/.test(device.id)
    ) {
        throw new Error("Invalid device ID.");
    }

    const existing = await db.prepare(
        `SELECT user_id, revoked_at
         FROM devices
         WHERE id = ?
         LIMIT 1`
    ).bind(device.id).first<{
        user_id: string;
        revoked_at: string | null;
    }>();

    if (existing && existing.user_id !== userId) {
        throw new Error("Device ID already belongs to another account.");
    }

    if (existing && existing.revoked_at) {
        throw new Error("This device has been revoked.");
    }

        const expirationDate = new Date(
        Date.now() - 7 * 24 * 60 * 60 * 1000
    ).toISOString();

    await db.batch([
        db.prepare(
            `INSERT INTO devices (
                id,
                user_id,
                platform,
                device_name,
                created_at,
                last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                platform = excluded.platform,
                device_name = excluded.device_name,
                last_seen_at = excluded.last_seen_at`
        ).bind(
            device.id,
            userId,
            device.platform,
            device.deviceName,
            timestamp,
            timestamp
        ),

        db.prepare(
            `INSERT OR IGNORE INTO message_deliveries (
                message_id,
                device_id,
                created_at
            )
            SELECT
                q.id,
                ?,
                q.created_at
            FROM queued_messages q
            WHERE q.to_user_id = ?
              AND q.created_at >= ?`
        ).bind(
            device.id,
            userId,
            expirationDate
        )
    ]);

    return device.id;
}

async function createSession(
    db: D1Database,
    userId: string,
    deviceId: string
): Promise<string> {
    const token = createToken();

    await db.prepare(
        `INSERT INTO sessions (token, user_id, device_id, created_at)
         VALUES (?, ?, ?, ?)`
    ).bind(
        token,
        userId,
        deviceId,
        new Date().toISOString()
    ).run();

    return token;
}

export async function signUp(
    db: D1Database,
    input: AuthInput
): Promise<AuthResult> {
    const username = normalizeUsername(input.username);
    const password = String(input.password || "");
    const displayName = String(
        input.displayName || username
    ).trim().slice(0, 60);
    const email = normalizeEmail(input.email || "");

    if (!/^[a-z0-9._]{3,32}$/.test(username)) {
        return failure(
            "bad_username",
            "Use 3-32 lowercase letters, numbers, dots, or underscores."
        );
    }

    if (password.length < 8) {
        return failure(
            "bad_password",
            "Password must be at least 8 characters."
        );
    }

    if (email && !isValidEmail(email)) {
        return failure(
            "bad_email",
            "Enter a valid recovery email address."
        );
    }

    if (email) {
        const existingEmail = await db.prepare(
            `SELECT id FROM users WHERE email = ? LIMIT 1`
        ).bind(email).first<{ id: string }>();

        if (existingEmail) {
            return failure(
                "email_taken",
                "That recovery email is already used by another account."
            );
        }
    }

    const existingUser = await getUserByUsername(db, username);

    if (existingUser) {
        return failure(
            "username_taken",
            "That Blinq ID is already taken."
        );
    }

    const passwordData = await hashPassword(password);
    const timestamp = new Date().toISOString();

    const allocation = await db.prepare(
        `INSERT INTO meta (key, value)
         VALUES ('next_user_id', '2')
         ON CONFLICT(key) DO UPDATE
         SET value = CAST(CAST(meta.value AS INTEGER) + 1 AS TEXT)
         RETURNING CAST(value AS INTEGER) - 1 AS allocated_id`
    ).first<{ allocated_id: number }>();

    if (!allocation || !Number.isInteger(allocation.allocated_id)) {
        return failure(
            "server_error",
            "Unable to create the account."
        );
    }

    const userId = `u${allocation.allocated_id}`;

    try {
        await db.prepare(
            `INSERT INTO users (
                id,
                username,
                display_name,
                password_salt,
                password_hash,
                status,
                personal_message,
                avatar,
                theme_color,
                searchable,
                email,
                created_at,
                last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
            userId,
            username,
            displayName || username,
            passwordData.salt,
            passwordData.hash,
            "Available",
            "",
            "",
            "",
            1,
            email,
            timestamp,
            timestamp
        ).run();

        const user = await getUserById(db, userId);

        if (!user) {
            return failure(
                "server_error",
                "The account was created, but could not be loaded."
            );
        }

        const deviceId = await registerDevice(db, user.id, input);
        const token = await createSession(db, user.id, deviceId);

        return {
            ok: true,
            user,
            token,
            deviceId
        };
    } catch {
        return failure(
            "server_error",
            "Unable to complete account registration."
        );
    }
}

export async function signIn(
    db: D1Database,
    usernameInput: string,
    passwordInput: string,
    deviceInput: DeviceInput = {}
): Promise<AuthResult> {
    const username = normalizeUsername(usernameInput);
    const user = await getUserByUsername(db, username);

    if (
        !user ||
        !(await verifyPassword(
            String(passwordInput || ""),
            user.password_salt,
            user.password_hash
        ))
    ) {
        return failure(
            "bad_login",
            "Blinq ID or password is incorrect."
        );
    }

    try {
        const deviceId = await registerDevice(
            db,
            user.id,
            deviceInput
        );

        const token = await createSession(
            db,
            user.id,
            deviceId
        );

        return {
            ok: true,
            user,
            token,
            deviceId
        };
    } catch {
        return failure(
            "device_error",
            "Unable to register this device."
        );
    }
}

export async function resumeSession(
    db: D1Database,
    tokenInput: string
): Promise<AuthResult> {
    const token = String(tokenInput || "");

    if (!token) {
        return failure(
            "bad_session",
            "Saved sign-in expired."
        );
    }

    const session = await db.prepare(
        `SELECT
            user_id,
            device_id
         FROM sessions
         WHERE token = ?
         LIMIT 1`
    ).bind(token).first<{
        user_id: string;
        device_id: string | null;
    }>();

    if (!session) {
        return failure(
            "bad_session",
            "Saved sign-in expired."
        );
    }

    const user = await getUserById(db, session.user_id);

    if (!user) {
        return failure(
            "bad_session",
            "Saved sign-in expired."
        );
    }

    try {
        let deviceId = session.device_id;

        if (deviceId) {
            const device = await db.prepare(
                `SELECT id
                 FROM devices
                 WHERE id = ?
                   AND user_id = ?
                   AND revoked_at IS NULL
                 LIMIT 1`
            ).bind(deviceId, user.id).first<{ id: string }>();

            if (!device) {
                return failure(
                    "bad_session",
                    "This device session has been revoked."
                );
            }

            await db.prepare(
                `UPDATE devices
                 SET last_seen_at = ?
                 WHERE id = ?`
            ).bind(
                new Date().toISOString(),
                deviceId
            ).run();
        } else {
            // Compatibility for sessions created before device registration.
            deviceId = await registerDevice(db, user.id);

            await db.prepare(
                `UPDATE sessions
                 SET device_id = ?
                 WHERE token = ?`
            ).bind(deviceId, token).run();
        }

        return {
            ok: true,
            user,
            token,
            deviceId
        };
    } catch {
        return failure(
            "bad_session",
            "Unable to restore this device session."
        );
    }
}


export interface SessionActionSuccess {
    ok: true;
    deviceId: string;
    token?: string;
}

export interface SessionActionFailure {
    ok: false;
    code: string;
    message: string;
}

export type SessionActionResult =
    | SessionActionSuccess
    | SessionActionFailure;

export async function signOut(
    db: D1Database,
    tokenInput: string
): Promise<SessionActionResult> {
    const token = String(tokenInput || "");

    if (!token) {
        return failure("bad_session", "Invalid session.");
    }

    const session = await db.prepare(
        `SELECT s.user_id, s.device_id
         FROM sessions s
         INNER JOIN devices d
             ON d.id = s.device_id
             AND d.user_id = s.user_id
         WHERE s.token = ?
           AND d.revoked_at IS NULL
         LIMIT 1`
    ).bind(token).first<{
        user_id: string;
        device_id: string;
    }>();

    if (!session || !session.device_id) {
        return failure("bad_session", "Session is no longer valid.");
    }

    await db.prepare(
        `DELETE FROM sessions
         WHERE user_id = ?
           AND device_id = ?`
    ).bind(session.user_id, session.device_id).run();

    return {
        ok: true,
        deviceId: session.device_id
    };
}

export async function changePassword(
    db: D1Database,
    tokenInput: string,
    currentPasswordInput: string,
    newPasswordInput: string
): Promise<SessionActionResult> {
    const token = String(tokenInput || "");
    const currentPassword = String(currentPasswordInput || "");
    const newPassword = String(newPasswordInput || "");

    if (!token) {
        return failure("bad_session", "Invalid session.");
    }

    if (newPassword.length < 8) {
        return failure(
            "bad_password",
            "New password must be at least 8 characters."
        );
    }

    if (currentPassword === newPassword) {
        return failure(
            "same_password",
            "Your new password must be different."
        );
    }

    const session = await db.prepare(
        `SELECT
            s.user_id,
            s.device_id,
            u.password_salt,
            u.password_hash
         FROM sessions s
         INNER JOIN users u
             ON u.id = s.user_id
         INNER JOIN devices d
             ON d.id = s.device_id
             AND d.user_id = s.user_id
         WHERE s.token = ?
           AND d.revoked_at IS NULL
         LIMIT 1`
    ).bind(token).first<{
        user_id: string;
        device_id: string;
        password_salt: string;
        password_hash: string;
    }>();

    if (!session || !session.device_id) {
        return failure("bad_session", "Session is no longer valid.");
    }

    const passwordIsValid = await verifyPassword(
        currentPassword,
        session.password_salt,
        session.password_hash
    );

    if (!passwordIsValid) {
        return failure(
            "wrong_password",
            "Your current password is incorrect."
        );
    }

    const passwordData = await hashPassword(newPassword);
    const newToken = createToken();
    const timestamp = new Date().toISOString();

    await db.batch([
        db.prepare(
            `UPDATE users
             SET password_salt = ?,
                 password_hash = ?
             WHERE id = ?`
        ).bind(
            passwordData.salt,
            passwordData.hash,
            session.user_id
        ),

        db.prepare(
            `DELETE FROM sessions
             WHERE user_id = ?`
        ).bind(session.user_id),

        db.prepare(
            `INSERT INTO sessions (
                token,
                user_id,
                device_id,
                created_at
             ) VALUES (?, ?, ?, ?)`
        ).bind(
            newToken,
            session.user_id,
            session.device_id,
            timestamp
        ),

        db.prepare(
            `UPDATE devices
             SET last_seen_at = ?
             WHERE id = ?`
        ).bind(timestamp, session.device_id)
    ]);

    return {
        ok: true,
        deviceId: session.device_id,
        token: newToken
    };
}

