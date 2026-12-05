
import { env } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import {
    signUp,
    signIn,
    resumeSession,
    signOut,
    changePassword
} from "../src/auth/authentication";

describe("Device authentication", () => {
    it("registers a device during signup", async () => {
        const deviceId = crypto.randomUUID();

        const result = await signUp(env.BLINQ_DB, {
            username: `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
            password: "TestPassword123!",
            displayName: "Test User",
            deviceId,
            platform: "windows",
            deviceName: "Test Windows PC"
        });

        expect(result.ok).toBe(true);

        if (!result.ok) return;

        expect(result.deviceId).toBe(deviceId);
        expect(result.token).toBeTruthy();

        const device = await env.BLINQ_DB.prepare(
            "SELECT * FROM devices WHERE id = ?"
        ).bind(deviceId).first<{
            user_id: string;
            platform: string;
            device_name: string;
        }>();

        expect(device).not.toBeNull();
        expect(device?.platform).toBe("windows");
        expect(device?.device_name).toBe("Test Windows PC");
    });

    it("reuses a device record but creates a new session", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const deviceId = crypto.randomUUID();

        const signup = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId,
            platform: "windows",
            deviceName: "Windows PC"
        });

        expect(signup.ok).toBe(true);
        if (!signup.ok) return;

        const login = await signIn(
            env.BLINQ_DB,
            username,
            "TestPassword123!",
            {
                deviceId,
                platform: "windows",
                deviceName: "Windows PC"
            }
        );

        expect(login.ok).toBe(true);
        if (!login.ok) return;

        expect(login.deviceId).toBe(deviceId);
        expect(login.token).not.toBe(signup.token);

        const devices = await env.BLINQ_DB.prepare(
            "SELECT COUNT(*) AS count FROM devices WHERE user_id = ?"
        ).bind(signup.user.id).first<{ count: number }>();

        expect(devices?.count).toBe(1);
    });

    it("allows multiple devices on one account", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

        const signup = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID(),
            platform: "windows"
        });

        expect(signup.ok).toBe(true);
        if (!signup.ok) return;

        const androidDeviceId = crypto.randomUUID();

        const login = await signIn(
            env.BLINQ_DB,
            username,
            "TestPassword123!",
            {
                deviceId: androidDeviceId,
                platform: "android",
                deviceName: "Android Phone"
            }
        );

        expect(login.ok).toBe(true);
        if (!login.ok) return;

        const devices = await env.BLINQ_DB.prepare(
            "SELECT COUNT(*) AS count FROM devices WHERE user_id = ?"
        ).bind(signup.user.id).first<{ count: number }>();

        expect(devices?.count).toBe(2);
        expect(login.deviceId).toBe(androidDeviceId);
    });

    it("restores the same device when resuming a session", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const deviceId = crypto.randomUUID();

        const signup = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId,
            platform: "windows"
        });

        expect(signup.ok).toBe(true);
        if (!signup.ok) return;

        const resumed = await resumeSession(
            env.BLINQ_DB,
            signup.token
        );

        expect(resumed.ok).toBe(true);

        if (!resumed.ok) return;

        expect(resumed.deviceId).toBe(deviceId);
        expect(resumed.token).toBe(signup.token);
    });

    it("rejects sessions belonging to revoked devices", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const deviceId = crypto.randomUUID();

        const signup = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId,
            platform: "windows"
        });

        expect(signup.ok).toBe(true);
        if (!signup.ok) return;

        await env.BLINQ_DB.prepare(
            "UPDATE devices SET revoked_at = ? WHERE id = ?"
        ).bind(new Date().toISOString(), deviceId).run();

        const resumed = await resumeSession(
            env.BLINQ_DB,
            signup.token
        );

        expect(resumed.ok).toBe(false);

        if (!resumed.ok) {
            expect(resumed.code).toBe("bad_session");
        }
    });
	
	
    it("logs out one device without affecting other devices", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

        const windows = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID(),
            platform: "windows"
        });

        expect(windows.ok).toBe(true);
        if (!windows.ok) return;

        const android = await signIn(
            env.BLINQ_DB,
            username,
            "TestPassword123!",
            {
                deviceId: crypto.randomUUID(),
                platform: "android"
            }
        );

        expect(android.ok).toBe(true);
        if (!android.ok) return;

        const logout = await signOut(env.BLINQ_DB, windows.token);

        expect(logout.ok).toBe(true);

        const windowsResume = await resumeSession(
            env.BLINQ_DB,
            windows.token
        );

        const androidResume = await resumeSession(
            env.BLINQ_DB,
            android.token
        );

        expect(windowsResume.ok).toBe(false);
        expect(androidResume.ok).toBe(true);
    });

    it("invalidates every session belonging to the signed-out device", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const deviceId = crypto.randomUUID();

        const first = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId,
            platform: "windows"
        });

        expect(first.ok).toBe(true);
        if (!first.ok) return;

        const second = await signIn(
            env.BLINQ_DB,
            username,
            "TestPassword123!",
            {
                deviceId,
                platform: "windows"
            }
        );

        expect(second.ok).toBe(true);
        if (!second.ok) return;

        const logout = await signOut(env.BLINQ_DB, second.token);

        expect(logout.ok).toBe(true);

        const firstResume = await resumeSession(
            env.BLINQ_DB,
            first.token
        );

        const secondResume = await resumeSession(
            env.BLINQ_DB,
            second.token
        );

        expect(firstResume.ok).toBe(false);
        expect(secondResume.ok).toBe(false);
    });

    it("changes password and preserves only the initiating device session", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

        const windows = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID(),
            platform: "windows"
        });

        expect(windows.ok).toBe(true);
        if (!windows.ok) return;

        const android = await signIn(
            env.BLINQ_DB,
            username,
            "TestPassword123!",
            {
                deviceId: crypto.randomUUID(),
                platform: "android"
            }
        );

        expect(android.ok).toBe(true);
        if (!android.ok) return;

        const changed = await changePassword(
            env.BLINQ_DB,
            windows.token,
            "TestPassword123!",
            "NewPassword456!"
        );

        expect(changed.ok).toBe(true);
        if (!changed.ok) return;

        expect(changed.token).toBeTruthy();
        expect(changed.token).not.toBe(windows.token);

        const oldWindows = await resumeSession(
            env.BLINQ_DB,
            windows.token
        );

        const oldAndroid = await resumeSession(
            env.BLINQ_DB,
            android.token
        );

        const newWindows = await resumeSession(
            env.BLINQ_DB,
            changed.token!
        );

        expect(oldWindows.ok).toBe(false);
        expect(oldAndroid.ok).toBe(false);
        expect(newWindows.ok).toBe(true);

        const oldLogin = await signIn(
            env.BLINQ_DB,
            username,
            "TestPassword123!"
        );

        const newLogin = await signIn(
            env.BLINQ_DB,
            username,
            "NewPassword456!"
        );

        expect(oldLogin.ok).toBe(false);
        expect(newLogin.ok).toBe(true);
    });

    it("rejects an incorrect current password without changing sessions", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

        const signup = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID(),
            platform: "windows"
        });

        expect(signup.ok).toBe(true);
        if (!signup.ok) return;

        const changed = await changePassword(
            env.BLINQ_DB,
            signup.token,
            "WrongPassword123!",
            "NewPassword456!"
        );

        expect(changed.ok).toBe(false);

        if (!changed.ok) {
            expect(changed.code).toBe("wrong_password");
        }

        const resumed = await resumeSession(
            env.BLINQ_DB,
            signup.token
        );

        expect(resumed.ok).toBe(true);
    });

    it("rejects a password change when the new password is unchanged", async () => {
        const username = `test_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

        const signup = await signUp(env.BLINQ_DB, {
            username,
            password: "TestPassword123!",
            deviceId: crypto.randomUUID(),
            platform: "windows"
        });

        expect(signup.ok).toBe(true);
        if (!signup.ok) return;

        const changed = await changePassword(
            env.BLINQ_DB,
            signup.token,
            "TestPassword123!",
            "TestPassword123!"
        );

        expect(changed.ok).toBe(false);

        if (!changed.ok) {
            expect(changed.code).toBe("same_password");
        }

        const resumed = await resumeSession(
            env.BLINQ_DB,
            signup.token
        );

        expect(resumed.ok).toBe(true);
    });

});
