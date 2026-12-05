
import { BlinqConnection } from "./durable/BlinqConnection";
import {
    signUp,
    signIn,
    resumeSession,
    signOut,
    changePassword
} from "./auth/authentication";

export { BlinqConnection };

interface Env {
    BLINQ_CONNECTION: DurableObjectNamespace;
    BLINQ_DB: D1Database;
}

interface AuthRequest {
    username?: string;
    password?: string;
    currentPassword?: string;
    newPassword?: string;
    displayName?: string;
    email?: string;
    token?: string;
    deviceId?: string;
    platform?: string;
    deviceName?: string;
}

function methodNotAllowed(): Response {
    return new Response("Method not allowed", {
        status: 405
    });
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        const url = new URL(request.url);

        if (url.pathname === "/health") {
            return Response.json({
                status: "ok",
                service: "Blinq Messenger",
                version: "1.0.0"
            });
        }

        const testRoutes = [
            "/test/signup",
            "/test/login",
            "/test/resume",
            "/test/logout",
            "/test/change-password"
        ];

        if (testRoutes.includes(url.pathname)) {
            if (request.method !== "POST") {
                return methodNotAllowed();
            }

            try {
                const input = await request.json() as AuthRequest;
                let result;

                switch (url.pathname) {
                    case "/test/signup":
                        result = await signUp(env.BLINQ_DB, {
                            username: input.username || "",
                            password: input.password || "",
                            displayName: input.displayName,
                            email: input.email,
                            deviceId: input.deviceId,
                            platform: input.platform,
                            deviceName: input.deviceName
                        });
                        break;

                    case "/test/login":
                        result = await signIn(
                            env.BLINQ_DB,
                            input.username || "",
                            input.password || "",
                            {
                                deviceId: input.deviceId,
                                platform: input.platform,
                                deviceName: input.deviceName
                            }
                        );
                        break;

                    case "/test/resume":
                        result = await resumeSession(
                            env.BLINQ_DB,
                            input.token || ""
                        );
                        break;

                    case "/test/logout":
                        result = await signOut(
                            env.BLINQ_DB,
                            input.token || ""
                        );
                        break;

                    case "/test/change-password":
                        result = await changePassword(
                            env.BLINQ_DB,
                            input.token || "",
                            input.currentPassword || "",
                            input.newPassword || ""
                        );
                        break;
                }

                if (!result) {
                    return Response.json({
                        ok: false,
                        code: "server_error",
                        message: "Unknown authentication operation."
                    }, {
                        status: 500
                    });
                }

                if (!result.ok) {
                    return Response.json(result, {
                        status: 400
                    });
                }

                if ("user" in result) {
    const authResult = result as {
        ok: true;
        user: {
            id: string;
            username: string;
            display_name: string;
        };
        token: string;
        deviceId: string;
    };

    return Response.json({
        ok: true,
        user: {
            id: authResult.user.id,
            username: authResult.user.username,
            displayName: authResult.user.display_name
        },
        token: authResult.token,
        deviceId: authResult.deviceId
    });
}

                return Response.json(result);
            } catch {
                return Response.json({
                    ok: false,
                    code: "server_error",
                    message: "Unable to process authentication."
                }, {
                    status: 500
                });
            }
        }

        
        if (url.pathname === "/ws") {
            if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
                return new Response("WebSocket upgrade required", {
                    status: 426
                });
            }

            const authorization = request.headers.get("Authorization") || "";
            const match = authorization.match(/^Bearer\s+(.+)$/i);

            if (!match) {
                return Response.json({
                    ok: false,
                    code: "UNAUTHORIZED",
                    message: "Authentication required."
                }, {
                    status: 401
                });
            }

            try {
                const auth = await resumeSession(
                    env.BLINQ_DB,
                    match[1].trim()
                );

                if (!auth.ok) {
                    return Response.json({
                        ok: false,
                        code: "UNAUTHORIZED",
                        message: "Invalid or expired session."
                    }, {
                        status: 401
                    });
                }

                // Each account receives its own Durable Object.
                const id = env.BLINQ_CONNECTION.idFromName(auth.user.id);
                const connection = env.BLINQ_CONNECTION.get(id);

                // Pass verified identity to the Durable Object.
                const headers = new Headers(request.headers);

                headers.set("X-Blinq-Authenticated-User", auth.user.id);
                headers.set("X-Blinq-Authenticated-Device", auth.deviceId);

                return connection.fetch(
                    new Request(request, { headers })
                );
            } catch {
                return Response.json({
                    ok: false,
                    code: "CONNECTION_FAILED",
                    message: "Unable to establish the connection."
                }, {
                    status: 500
                });
            }
        }


        return new Response("Blinq Messenger backend is running.");
    }
};
