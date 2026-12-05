
import type { PublicUser } from "../auth/users";
import { areContacts, resolveRecipient } from "../messaging/repository";

const BLINQ_DOMAIN = "blinqm.net";
const MAX_SEARCH_RESULTS = 20;

interface ContactUserRow {
    id: string;
    username: string;
    display_name: string;
    status: string;
    personal_message: string;
    avatar: string;
    theme_color: string;
    searchable: number;
    last_seen_at: string;
}

function toPublicUser(user: ContactUserRow): PublicUser {
    return {
        id: user.id,
        username: user.username,
        blinqId: user.username + "@" + BLINQ_DOMAIN,
        displayName: user.display_name,
        status: user.status,
        personalMessage: user.personal_message,
        avatar: user.avatar,
        themeColor: user.theme_color,
        searchable: user.searchable === 1,
        lastSeenAt: user.last_seen_at
    };
}

const PUBLIC_USER_COLUMNS = `
    u.id,
    u.username,
    u.display_name,
    u.status,
    u.personal_message,
    u.avatar,
    u.theme_color,
    u.searchable,
    u.last_seen_at
`;

export async function searchUsers(
    db: D1Database,
    currentUserId: string,
    searchTerm: string
): Promise<PublicUser[]> {
    const term = searchTerm.trim().toLowerCase();

    if (!term) {
        return [];
    }

    const result = await db.prepare(`
        SELECT ${PUBLIC_USER_COLUMNS}
        FROM users u
        WHERE u.id != ?
          AND u.searchable = 1
          AND (
              instr(lower(u.username), ?) > 0
              OR instr(lower(u.display_name), ?) > 0
          )
        ORDER BY u.username COLLATE NOCASE ASC
        LIMIT ?
    `)
        .bind(currentUserId, term, term, MAX_SEARCH_RESULTS)
        .all<ContactUserRow>();

    return (result.results ?? []).map(toPublicUser);
}

export async function getContacts(
    db: D1Database,
    userId: string
): Promise<PublicUser[]> {
    const result = await db.prepare(`
        SELECT ${PUBLIC_USER_COLUMNS}
        FROM contacts c
        INNER JOIN users u
            ON (
                (c.a = ? AND u.id = c.b)
                OR
                (c.b = ? AND u.id = c.a)
            )
        ORDER BY u.username COLLATE NOCASE ASC
    `)
        .bind(userId, userId)
        .all<ContactUserRow>();

    return (result.results ?? []).map(toPublicUser);
}


export interface ContactRequestSuccess {
    ok: true;
    requestId: string;
}

export interface ContactRequestFailure {
    ok: false;
    code: string;
    message: string;
}

export type ContactRequestResult =
    | ContactRequestSuccess
    | ContactRequestFailure;

function requestFailure(
    code: string,
    message: string
): ContactRequestFailure {
    return { ok: false, code, message };
}

export async function sendContactRequest(
    db: D1Database,
    fromUserId: string,
    recipientBlinqId: string
): Promise<ContactRequestResult> {
    const recipient = await resolveRecipient(db, recipientBlinqId);

    if (!recipient) {
        return requestFailure(
            "user_not_found",
            "That Blinq user could not be found."
        );
    }

    if (recipient.id === fromUserId) {
        return requestFailure(
            "cannot_add_self",
            "You cannot send a contact request to yourself."
        );
    }

    if (await areContacts(db, fromUserId, recipient.id)) {
        return requestFailure(
            "already_contacts",
            "You are already contacts."
        );
    }

    const existing = await db.prepare(`
        SELECT id, from_user_id
        FROM contact_requests
        WHERE status = 'pending'
          AND (
              (from_user_id = ? AND to_user_id = ?)
              OR
              (from_user_id = ? AND to_user_id = ?)
          )
        LIMIT 1
    `)
        .bind(
            fromUserId,
            recipient.id,
            recipient.id,
            fromUserId
        )
        .first<{
            id: string;
            from_user_id: string;
        }>();

    if (existing) {
        if (existing.from_user_id === fromUserId) {
            return requestFailure(
                "request_already_sent",
                "You have already sent a request to this user."
            );
        }

        return requestFailure(
            "incoming_request_exists",
            "This user has already sent you a contact request."
        );
    }

    const requestId = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    const insert = await db.prepare(`
        INSERT INTO contact_requests (
            id,
            from_user_id,
            to_user_id,
            status,
            created_at
        )
        SELECT ?, ?, ?, 'pending', ?
        WHERE NOT EXISTS (
            SELECT 1
            FROM contact_requests
            WHERE status = 'pending'
              AND (
                  (from_user_id = ? AND to_user_id = ?)
                  OR
                  (from_user_id = ? AND to_user_id = ?)
              )
        )
    `)
        .bind(
            requestId,
            fromUserId,
            recipient.id,
            createdAt,
            fromUserId,
            recipient.id,
            recipient.id,
            fromUserId
        )
        .run();

    if (insert.meta.changes === 0) {
        return requestFailure(
            "request_already_exists",
            "A contact request already exists between these users."
        );
    }

    return {
        ok: true,
        requestId
    };
}

export async function acceptContactRequest(
    db: D1Database,
    userId: string,
    requestId: string
): Promise<ContactRequestResult> {
    const request = await db.prepare(`
        SELECT id, from_user_id, to_user_id
        FROM contact_requests
        WHERE id = ?
          AND to_user_id = ?
          AND status = 'pending'
        LIMIT 1
    `)
        .bind(requestId, userId)
        .first<{
            id: string;
            from_user_id: string;
            to_user_id: string;
        }>();

    if (!request) {
        return requestFailure(
            "request_not_found",
            "That pending contact request could not be found."
        );
    }

    const firstUserId = request.from_user_id < request.to_user_id
        ? request.from_user_id
        : request.to_user_id;

    const secondUserId = request.from_user_id < request.to_user_id
        ? request.to_user_id
        : request.from_user_id;

    const respondedAt = new Date().toISOString();

    await db.batch([
        db.prepare(`
            UPDATE contact_requests
            SET status = 'accepted',
                responded_at = ?
            WHERE id = ?
              AND to_user_id = ?
              AND status = 'pending'
        `).bind(respondedAt, requestId, userId),

        db.prepare(`
            INSERT OR IGNORE INTO contacts (a, b, created_at)
            SELECT ?, ?, ?
            WHERE EXISTS (
                SELECT 1
                FROM contact_requests
                WHERE id = ?
                  AND to_user_id = ?
                  AND status = 'accepted'
                  AND responded_at = ?
            )
        `).bind(
            firstUserId,
            secondUserId,
            respondedAt,
            requestId,
            userId,
            respondedAt
        )
    ]);

    const accepted = await db.prepare(`
        SELECT 1
        FROM contacts
        WHERE a = ? AND b = ?
        LIMIT 1
    `)
        .bind(firstUserId, secondUserId)
        .first();

    if (!accepted) {
        return requestFailure(
            "request_not_found",
            "The contact request could not be accepted."
        );
    }

    return {
        ok: true,
        requestId
    };
}

export async function rejectContactRequest(
    db: D1Database,
    userId: string,
    requestId: string
): Promise<ContactRequestResult> {
    const result = await db.prepare(`
        UPDATE contact_requests
        SET status = 'rejected',
            responded_at = ?
        WHERE id = ?
          AND to_user_id = ?
          AND status = 'pending'
    `)
        .bind(
            new Date().toISOString(),
            requestId,
            userId
        )
        .run();

    if (result.meta.changes === 0) {
        return requestFailure(
            "request_not_found",
            "That pending contact request could not be found."
        );
    }

    return {
        ok: true,
        requestId
    };
}


export interface ContactRequestEntry {
    id: string;
    createdAt: string;
    user: PublicUser;
}

interface ContactRequestRow extends ContactUserRow {
    request_id: string;
    request_created_at: string;
}

export async function getIncomingContactRequests(
    db: D1Database,
    userId: string
): Promise<ContactRequestEntry[]> {
    const result = await db.prepare(`
        SELECT
            cr.id AS request_id,
            cr.created_at AS request_created_at,
            ${PUBLIC_USER_COLUMNS}
        FROM contact_requests cr
        INNER JOIN users u
            ON u.id = cr.from_user_id
        WHERE cr.to_user_id = ?
          AND cr.status = 'pending'
        ORDER BY cr.created_at ASC
    `)
        .bind(userId)
        .all<ContactRequestRow>();

    return (result.results ?? []).map(row => ({
        id: row.request_id,
        createdAt: row.request_created_at,
        user: toPublicUser(row)
    }));
}

export async function getOutgoingContactRequests(
    db: D1Database,
    userId: string
): Promise<ContactRequestEntry[]> {
    const result = await db.prepare(`
        SELECT
            cr.id AS request_id,
            cr.created_at AS request_created_at,
            ${PUBLIC_USER_COLUMNS}
        FROM contact_requests cr
        INNER JOIN users u
            ON u.id = cr.to_user_id
        WHERE cr.from_user_id = ?
          AND cr.status = 'pending'
        ORDER BY cr.created_at ASC
    `)
        .bind(userId)
        .all<ContactRequestRow>();

    return (result.results ?? []).map(row => ({
        id: row.request_id,
        createdAt: row.request_created_at,
        user: toPublicUser(row)
    }));
}


export async function removeContact(
    db: D1Database,
    userId: string,
    contactUserId: string
): Promise<ContactRequestResult> {
    if (!contactUserId || userId === contactUserId) {
        return requestFailure(
            "invalid_contact",
            "That contact cannot be removed."
        );
    }

    const firstUserId = userId < contactUserId
        ? userId
        : contactUserId;

    const secondUserId = userId < contactUserId
        ? contactUserId
        : userId;

    const result = await db.prepare(`
        DELETE FROM contacts
        WHERE a = ? AND b = ?
    `)
        .bind(firstUserId, secondUserId)
        .run();

    if (result.meta.changes === 0) {
        return requestFailure(
            "contact_not_found",
            "That contact relationship could not be found."
        );
    }

    return {
        ok: true,
        requestId: ""
    };
}


