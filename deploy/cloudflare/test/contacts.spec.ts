import { env } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { signUp } from "../src/auth/authentication";
import {
    searchUsers,
    getContacts,
    sendContactRequest,
    acceptContactRequest,
    rejectContactRequest,
    getIncomingContactRequests,
    getOutgoingContactRequests,
    removeContact
} from "../src/contacts/contacts";

async function createUser(displayName: string) {
    const username =
        "test_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);

    const result = await signUp(env.BLINQ_DB, {
        username,
        password: "TestPassword123!",
        displayName,
        deviceId: crypto.randomUUID(),
        platform: "windows"
    });

    if (!result.ok) {
        throw new Error("Could not create test user: " + result.message);
    }

    return result.user;
}


    it("sends a contact request using a Blinq ID", async () => {
        const sender = await createUser("Request Sender");
        const recipient = await createUser("Request Recipient");

        const result = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username + "@blinqm.net"
        );

        expect(result.ok).toBe(true);

        if (!result.ok) return;

        const request = await env.BLINQ_DB.prepare(
            "SELECT * FROM contact_requests WHERE id = ?"
        ).bind(result.requestId).first<{
            from_user_id: string;
            to_user_id: string;
            status: string;
        }>();

        expect(request?.from_user_id).toBe(sender.id);
        expect(request?.to_user_id).toBe(recipient.id);
        expect(request?.status).toBe("pending");
    });

    it("prevents sending a request to yourself", async () => {
        const user = await createUser("Self Request User");

        const result = await sendContactRequest(
            env.BLINQ_DB,
            user.id,
            user.username
        );

        expect(result.ok).toBe(false);

        if (!result.ok) {
            expect(result.code).toBe("cannot_add_self");
        }
    });

    it("prevents duplicate pending contact requests", async () => {
        const sender = await createUser("Duplicate Sender");
        const recipient = await createUser("Duplicate Recipient");

        const first = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username
        );

        const second = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username
        );

        expect(first.ok).toBe(true);
        expect(second.ok).toBe(false);

        if (!second.ok) {
            expect(second.code).toBe("request_already_sent");
        }
    });

    it("accepts a request and creates one canonical contact relationship", async () => {
        const sender = await createUser("Accept Sender");
        const recipient = await createUser("Accept Recipient");

        const sent = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username
        );

        expect(sent.ok).toBe(true);
        if (!sent.ok) return;

        const accepted = await acceptContactRequest(
            env.BLINQ_DB,
            recipient.id,
            sent.requestId
        );

        expect(accepted.ok).toBe(true);

        const contacts = await env.BLINQ_DB.prepare(`
            SELECT a, b FROM contacts
            WHERE (a = ? AND b = ?)
               OR (a = ? AND b = ?)
        `).bind(
            sender.id,
            recipient.id,
            recipient.id,
            sender.id
        ).all<{ a: string; b: string }>();

        expect(contacts.results).toHaveLength(1);
        expect(contacts.results[0].a).toBe(
            sender.id < recipient.id ? sender.id : recipient.id
        );
        expect(contacts.results[0].b).toBe(
            sender.id < recipient.id ? recipient.id : sender.id
        );
    });

    it("does not allow another user to accept a contact request", async () => {
        const sender = await createUser("Protected Sender");
        const recipient = await createUser("Protected Recipient");
        const attacker = await createUser("Unauthorized User");

        const sent = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username
        );

        expect(sent.ok).toBe(true);
        if (!sent.ok) return;

        const result = await acceptContactRequest(
            env.BLINQ_DB,
            attacker.id,
            sent.requestId
        );

        expect(result.ok).toBe(false);

        if (!result.ok) {
            expect(result.code).toBe("request_not_found");
        }
    });

    it("rejects a contact request without creating a relationship", async () => {
        const sender = await createUser("Reject Sender");
        const recipient = await createUser("Reject Recipient");

        const sent = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username
        );

        expect(sent.ok).toBe(true);
        if (!sent.ok) return;

        const rejected = await rejectContactRequest(
            env.BLINQ_DB,
            recipient.id,
            sent.requestId
        );

        expect(rejected.ok).toBe(true);

        const request = await env.BLINQ_DB.prepare(
            "SELECT status FROM contact_requests WHERE id = ?"
        ).bind(sent.requestId).first<{ status: string }>();

        expect(request?.status).toBe("rejected");

        const contacts = await getContacts(env.BLINQ_DB, recipient.id);

        expect(contacts.some(user => user.id === sender.id)).toBe(false);
    });

    it("does not allow another user to reject a contact request", async () => {
        const sender = await createUser("Reject Protected Sender");
        const recipient = await createUser("Reject Protected Recipient");
        const attacker = await createUser("Reject Attacker");

        const sent = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username
        );

        expect(sent.ok).toBe(true);
        if (!sent.ok) return;

        const result = await rejectContactRequest(
            env.BLINQ_DB,
            attacker.id,
            sent.requestId
        );

        expect(result.ok).toBe(false);

        if (!result.ok) {
            expect(result.code).toBe("request_not_found");
        }
    });


    it("retrieves incoming pending contact requests", async () => {
        const sender = await createUser("Incoming Sender");
        const recipient = await createUser("Incoming Recipient");

        const sent = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username
        );

        expect(sent.ok).toBe(true);
        if (!sent.ok) return;

        const requests = await getIncomingContactRequests(
            env.BLINQ_DB,
            recipient.id
        );

        expect(requests).toHaveLength(1);
        expect(requests[0].id).toBe(sent.requestId);
        expect(requests[0].user.id).toBe(sender.id);
        expect(requests[0].user.username).toBe(sender.username);
    });

    it("retrieves outgoing pending contact requests", async () => {
        const sender = await createUser("Outgoing Sender");
        const recipient = await createUser("Outgoing Recipient");

        const sent = await sendContactRequest(
            env.BLINQ_DB,
            sender.id,
            recipient.username
        );

        expect(sent.ok).toBe(true);
        if (!sent.ok) return;

        const requests = await getOutgoingContactRequests(
            env.BLINQ_DB,
            sender.id
        );

        expect(requests).toHaveLength(1);
        expect(requests[0].id).toBe(sent.requestId);
        expect(requests[0].user.id).toBe(recipient.id);
        expect(requests[0].user.username).toBe(recipient.username);
    });


    it("removes an existing contact relationship", async () => {
        const first = await createUser("Remove First");
        const second = await createUser("Remove Second");

        await env.BLINQ_DB.prepare(
            "INSERT INTO contacts (a, b, created_at) VALUES (?, ?, ?)"
        ).bind(
            first.id < second.id ? first.id : second.id,
            first.id < second.id ? second.id : first.id,
            new Date().toISOString()
        ).run();

        const result = await removeContact(
            env.BLINQ_DB,
            first.id,
            second.id
        );

        expect(result.ok).toBe(true);

        const contacts = await getContacts(env.BLINQ_DB, first.id);

        expect(contacts.some(user => user.id === second.id)).toBe(false);
    });

    it("does not remove a contact relationship that does not exist", async () => {
        const first = await createUser("Missing First");
        const second = await createUser("Missing Second");

        const result = await removeContact(
            env.BLINQ_DB,
            first.id,
            second.id
        );

        expect(result.ok).toBe(false);

        if (!result.ok) {
            expect(result.code).toBe("contact_not_found");
        }
    });

    it("does not allow removing yourself as a contact", async () => {
        const user = await createUser("Self Removal");

        const result = await removeContact(
            env.BLINQ_DB,
            user.id,
            user.id
        );

        expect(result.ok).toBe(false);

        if (!result.ok) {
            expect(result.code).toBe("invalid_contact");
        }
    });


describe("Contacts", () => {
    it("searches users by username", async () => {
        const current = await createUser("Current User");
        const target = await createUser("Target User");

        const results = await searchUsers(
            env.BLINQ_DB,
            current.id,
            target.username
        );

        expect(results.some(user => user.id === target.id)).toBe(true);
    });

    it("searches users by display name", async () => {
        const current = await createUser("Current User");
        const target = await createUser("Unique Display Name");

        const results = await searchUsers(
            env.BLINQ_DB,
            current.id,
            "Unique Display"
        );

        expect(results.some(user => user.id === target.id)).toBe(true);
    });

    it("does not return the current user", async () => {
        const current = await createUser("Current User");

        const results = await searchUsers(
            env.BLINQ_DB,
            current.id,
            current.username
        );

        expect(results.some(user => user.id === current.id)).toBe(false);
    });

    it("does not return users who disabled search", async () => {
        const current = await createUser("Current User");
        const target = await createUser("Hidden User");

        await env.BLINQ_DB.prepare(
            "UPDATE users SET searchable = 0 WHERE id = ?"
        ).bind(target.id).run();

        const results = await searchUsers(
            env.BLINQ_DB,
            current.id,
            target.username
        );

        expect(results.some(user => user.id === target.id)).toBe(false);
    });

    it("returns accepted contacts in either relationship direction", async () => {
        const current = await createUser("Current User");
        const first = await createUser("First Contact");
        const second = await createUser("Second Contact");

        await env.BLINQ_DB.prepare(
            "INSERT INTO contacts (a, b, created_at) VALUES (?, ?, ?)"
        ).bind(
            current.id,
            first.id,
            new Date().toISOString()
        ).run();

        await env.BLINQ_DB.prepare(
            "INSERT INTO contacts (a, b, created_at) VALUES (?, ?, ?)"
        ).bind(
            second.id,
            current.id,
            new Date().toISOString()
        ).run();

        const results = await getContacts(env.BLINQ_DB, current.id);
        const contactIds = results.map(user => user.id);

        expect(contactIds).toContain(first.id);
        expect(contactIds).toContain(second.id);
        expect(contactIds).toHaveLength(2);
    });

    it("does not expose password fields in contact profiles", async () => {
        const current = await createUser("Current User");
        const target = await createUser("Target User");

        await env.BLINQ_DB.prepare(
            "INSERT INTO contacts (a, b, created_at) VALUES (?, ?, ?)"
        ).bind(
            current.id,
            target.id,
            new Date().toISOString()
        ).run();

        const results = await getContacts(env.BLINQ_DB, current.id);
        const contact = results.find(user => user.id === target.id);

        expect(contact).toBeDefined();
        expect(contact).not.toHaveProperty("password_hash");
        expect(contact).not.toHaveProperty("password_salt");
    });

    it("returns no results for an empty search", async () => {
        const current = await createUser("Current User");

        const results = await searchUsers(
            env.BLINQ_DB,
            current.id,
            "   "
        );

        expect(results).toEqual([]);
    });
});
