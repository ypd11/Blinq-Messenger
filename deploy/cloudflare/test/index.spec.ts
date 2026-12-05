
import {
    env,
    createExecutionContext,
    waitOnExecutionContext,
    SELF,
} from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import worker from '../src/index';
import { saveMessage } from "../src/messaging/repository";
import {
    sendContactRequest,
    acceptContactRequest
} from '../src/contacts/contacts';
import {
    signUp,
    signIn
} from '../src/auth/authentication';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe('Blinq Messenger Worker', () => {
    it('responds correctly to the health check (unit style)', async () => {
        const request = new IncomingRequest('http://example.com/health');
        const ctx = createExecutionContext();
        const response = await worker.fetch(request, env, ctx);

        await waitOnExecutionContext(ctx);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            status: 'ok',
            service: 'Blinq Messenger',
            version: '1.0.0',
        });
    });

    it('responds correctly to the health check (integration style)', async () => {
        const response = await SELF.fetch('https://example.com/health');

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            status: 'ok',
            service: 'Blinq Messenger',
            version: '1.0.0',
        });
    });

    it('logs out a device through the Worker route', async () => {
        const signupResponse = await SELF.fetch(
            'https://example.com/test/signup',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    username: 'workerlogout',
                    password: 'password123',
                    deviceId: 'worker-logout-device',
                    platform: 'windows'
                })
            }
        );

        const signup = await signupResponse.json() as {
            token: string;
        };

        expect(signupResponse.status).toBe(200);
        expect(signup.token).toBeTruthy();

        const logoutResponse = await SELF.fetch(
            'https://example.com/test/logout',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    token: signup.token
                })
            }
        );

        expect(logoutResponse.status).toBe(200);
        expect(await logoutResponse.json()).toMatchObject({
            ok: true,
            deviceId: 'worker-logout-device'
        });

        const resumeResponse = await SELF.fetch(
            'https://example.com/test/resume',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    token: signup.token
                })
            }
        );

        expect(resumeResponse.status).toBe(400);
    });

    it('changes password through the Worker route', async () => {
        const signupResponse = await SELF.fetch(
            'https://example.com/test/signup',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    username: 'workerpassword',
                    password: 'password123',
                    deviceId: 'worker-password-device',
                    platform: 'windows'
                })
            }
        );

        const signup = await signupResponse.json() as {
            token: string;
        };

        expect(signupResponse.status).toBe(200);

        const changeResponse = await SELF.fetch(
            'https://example.com/test/change-password',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    token: signup.token,
                    currentPassword: 'password123',
                    newPassword: 'newpassword456'
                })
            }
        );

        const changed = await changeResponse.json() as {
            ok: boolean;
            token: string;
            deviceId: string;
        };

        expect(changeResponse.status).toBe(200);
        expect(changed.ok).toBe(true);
        expect(changed.token).toBeTruthy();
        expect(changed.token).not.toBe(signup.token);

        const resumeResponse = await SELF.fetch(
            'https://example.com/test/resume',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    token: changed.token
                })
            }
        );

        expect(resumeResponse.status).toBe(200);
    });

    it('rejects WebSocket connections without an authentication token', async () => {
        const response = await SELF.fetch(
            'https://example.com/ws',
            {
                headers: {
                    'Upgrade': 'websocket'
                }
            }
        );

        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({
            ok: false,
            code: 'UNAUTHORIZED'
        });
    });

    it('rejects WebSocket connections with an invalid token', async () => {
        const response = await SELF.fetch(
            'https://example.com/ws',
            {
                headers: {
                    'Upgrade': 'websocket',
                    'Authorization': 'Bearer invalid-session-token'
                }
            }
        );

        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({
            ok: false,
            code: 'UNAUTHORIZED'
        });
    });

    it('accepts WebSocket connections with a valid session', async () => {
        const signupResponse = await SELF.fetch(
            'https://example.com/test/signup',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    username: 'workerwebsocket',
                    password: 'password123',
                    deviceId: 'worker-websocket-device',
                    platform: 'windows'
                })
            }
        );

        const signup = await signupResponse.json() as {
            token: string;
        };

        expect(signupResponse.status).toBe(200);
        expect(signup.token).toBeTruthy();

        const response = await SELF.fetch(
            'https://example.com/ws',
            {
                headers: {
                    'Upgrade': 'websocket',
                    'Authorization': `Bearer ${signup.token}`
                }
            }
        );

        expect(response.status).toBe(101);
        expect(response.webSocket).toBeTruthy();

        response.webSocket?.accept();
		response.webSocket?.close();;
    });
	
	    it('updates presence through an authenticated WebSocket', async () => {
        const username =
            'workerpresence' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);

        const signupResponse = await SELF.fetch(
            'https://example.com/test/signup',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    username,
                    password: 'password123',
                    deviceId: crypto.randomUUID(),
                    platform: 'windows'
                })
            }
        );

        const signup = await signupResponse.json() as {
            token: string;
        };

        expect(signupResponse.status).toBe(200);
        expect(signup.token).toBeTruthy();

        const response = await SELF.fetch(
            'https://example.com/ws',
            {
                headers: {
                    'Upgrade': 'websocket',
                    'Authorization': 'Bearer ' + signup.token
                }
            }
        );

        expect(response.status).toBe(101);
        expect(response.webSocket).toBeTruthy();

        const socket = response.webSocket!;
        socket.accept();

        const presenceResponse = new Promise<any>((resolve, reject) => {
            socket.addEventListener('message', (event) => {
                const data = JSON.parse(event.data as string);

                if (data.type === 'presenceSet') {
                    resolve(data);
                }

                if (data.type === 'error') {
                    reject(new Error(data.message));
                }
            });
        });

        socket.send(JSON.stringify({
            type: 'setPresence',
            status: 'Away',
            personalMessage: 'Testing presence'
        }));

        try {
            const result = await presenceResponse;

            expect(result.type).toBe('presenceSet');
            expect(result.user.status).toBe('Away');
            expect(result.user.personalMessage).toBe('Testing presence');
        } finally {
            socket.close();
        }
    });
	
	it('broadcasts presence updates to connected contacts', async () => {
    const usernameA =
        'presencea' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    const usernameB =
        'presenceb' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);

    const signupAResponse = await SELF.fetch(
        'https://example.com/test/signup',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: usernameA,
                password: 'password123',
                deviceId: crypto.randomUUID(),
                platform: 'windows'
            })
        }
    );

    const signupBResponse = await SELF.fetch(
        'https://example.com/test/signup',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: usernameB,
                password: 'password123',
                deviceId: crypto.randomUUID(),
                platform: 'windows'
            })
        }
    );

    const signupA = await signupAResponse.json() as { token: string };
    const signupB = await signupBResponse.json() as { token: string };

    expect(signupAResponse.status).toBe(200);
    expect(signupBResponse.status).toBe(200);

    const userA = await env.BLINQ_DB.prepare(
        'SELECT id FROM users WHERE username = ?'
    ).bind(usernameA).first<{ id: string }>();

    const userB = await env.BLINQ_DB.prepare(
        'SELECT id FROM users WHERE username = ?'
    ).bind(usernameB).first<{ id: string }>();

    expect(userA).toBeTruthy();
    expect(userB).toBeTruthy();

    const request = await sendContactRequest(
        env.BLINQ_DB,
        userA!.id,
        usernameB + '@blinqm.net'
    );

    expect(request.ok).toBe(true);

    if (!request.ok) {
        throw new Error(request.message);
    }

    const accepted = await acceptContactRequest(
        env.BLINQ_DB,
        userB!.id,
        request.requestId
    );

    expect(accepted.ok).toBe(true);

    const responseA = await SELF.fetch(
        'https://example.com/ws',
        {
            headers: {
                'Upgrade': 'websocket',
                'Authorization': 'Bearer ' + signupA.token
            }
        }
    );

    const responseB = await SELF.fetch(
        'https://example.com/ws',
        {
            headers: {
                'Upgrade': 'websocket',
                'Authorization': 'Bearer ' + signupB.token
            }
        }
    );

    expect(responseA.status).toBe(101);
    expect(responseB.status).toBe(101);
    expect(responseA.webSocket).toBeTruthy();
    expect(responseB.webSocket).toBeTruthy();

    const socketA = responseA.webSocket!;
    const socketB = responseB.webSocket!;

    socketA.accept();
    socketB.accept();

    const receivedPresence = new Promise<any>((resolve, reject) => {
        socketB.addEventListener('message', (event) => {
            const data = JSON.parse(event.data as string);

            if (data.type === 'presence') {
                resolve(data);
            }

            if (data.type === 'error') {
                reject(new Error(data.message));
            }
        });
    });

    try {
        socketA.send(JSON.stringify({
            type: 'setPresence',
            status: 'Busy',
            personalMessage: 'Available for testing'
        }));

        const result = await receivedPresence;

        expect(result.type).toBe('presence');
        expect(result.user.id).toBe(userA!.id);
        expect(result.user.status).toBe('Busy');
        expect(result.user.personalMessage).toBe('Available for testing');
        } finally {
        socketA.close();
        socketB.close();
    }
});

it('delivers messages immediately to connected contacts', async () => {
    const usernameA =
        'messagea' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    const usernameB =
        'messageb' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);

    const signupAResponse = await SELF.fetch(
        'https://example.com/test/signup',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: usernameA,
                password: 'password123',
                deviceId: crypto.randomUUID(),
                platform: 'windows'
            })
        }
    );

    const signupBResponse = await SELF.fetch(
        'https://example.com/test/signup',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: usernameB,
                password: 'password123',
                deviceId: crypto.randomUUID(),
                platform: 'windows'
            })
        }
    );

    const signupA = await signupAResponse.json() as { token: string };
    const signupB = await signupBResponse.json() as { token: string };

    expect(signupAResponse.status).toBe(200);
    expect(signupBResponse.status).toBe(200);

    const userA = await env.BLINQ_DB.prepare(
        'SELECT id FROM users WHERE username = ?'
    ).bind(usernameA).first<{ id: string }>();

    const userB = await env.BLINQ_DB.prepare(
        'SELECT id FROM users WHERE username = ?'
    ).bind(usernameB).first<{ id: string }>();

    expect(userA).toBeTruthy();
    expect(userB).toBeTruthy();

    const request = await sendContactRequest(
        env.BLINQ_DB,
        userA!.id,
        usernameB + '@blinqm.net'
    );

    expect(request.ok).toBe(true);

    if (!request.ok) {
        throw new Error(request.message);
    }

    const accepted = await acceptContactRequest(
        env.BLINQ_DB,
        userB!.id,
        request.requestId
    );

    expect(accepted.ok).toBe(true);

    const responseA = await SELF.fetch(
        'https://example.com/ws',
        {
            headers: {
                'Upgrade': 'websocket',
                'Authorization': 'Bearer ' + signupA.token
            }
        }
    );

    const responseB = await SELF.fetch(
        'https://example.com/ws',
        {
            headers: {
                'Upgrade': 'websocket',
                'Authorization': 'Bearer ' + signupB.token
            }
        }
    );

    expect(responseA.status).toBe(101);
    expect(responseB.status).toBe(101);

    const socketA = responseA.webSocket!;
    const socketB = responseB.webSocket!;

    socketA.accept();
    socketB.accept();

    try {
        const receivedMessage = new Promise<any>((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('Live message delivery timed out.'));
            }, 3000);

            socketB.addEventListener('message', (event) => {
                const data = JSON.parse(event.data as string);

                if (
                    data.type === 'message' &&
                    data.message?.body === 'Hello in real time!'
                ) {
                    clearTimeout(timeout);
                    resolve(data);
                }

                if (data.type === 'error') {
                    clearTimeout(timeout);
                    reject(new Error(data.message));
                }
            });
        });

        socketA.send(JSON.stringify({
            type: 'message',
            to: usernameB + '@blinqm.net',
            body: 'Hello in real time!',
            clientMessageId: crypto.randomUUID()
        }));

        const delivered = await receivedMessage;

        expect(delivered.message.body).toBe('Hello in real time!');
        expect(delivered.message.from).toBe(usernameA + '@blinqm.net');
        expect(delivered.message.to).toBe(usernameB + '@blinqm.net');

    } finally {
        socketA.close();
        socketB.close();
    }
});

it('keeps a user online until their last device disconnects', async () => {
    const usernameA =
        'lifecyclea' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    const usernameB =
        'lifecycleb' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);

    const signupAResponse = await SELF.fetch(
        'https://example.com/test/signup',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: usernameA,
                password: 'password123',
                deviceId: crypto.randomUUID(),
                platform: 'windows'
            })
        }
    );

    const signupBResponse = await SELF.fetch(
        'https://example.com/test/signup',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: usernameB,
                password: 'password123',
                deviceId: crypto.randomUUID(),
                platform: 'windows'
            })
        }
    );

    const signupA = await signupAResponse.json() as { token: string };
    const signupB = await signupBResponse.json() as { token: string };

    expect(signupAResponse.status).toBe(200);
    expect(signupBResponse.status).toBe(200);

    const userA = await env.BLINQ_DB.prepare(
        'SELECT id FROM users WHERE username = ?'
    ).bind(usernameA).first<{ id: string }>();

    const userB = await env.BLINQ_DB.prepare(
        'SELECT id FROM users WHERE username = ?'
    ).bind(usernameB).first<{ id: string }>();

    expect(userA).toBeTruthy();
    expect(userB).toBeTruthy();

    const request = await sendContactRequest(
        env.BLINQ_DB,
        userA!.id,
        usernameB + '@blinqm.net'
    );

    expect(request.ok).toBe(true);

    if (!request.ok) {
        throw new Error(request.message);
    }

    const accepted = await acceptContactRequest(
        env.BLINQ_DB,
        userB!.id,
        request.requestId
    );

    expect(accepted.ok).toBe(true);

    const secondDeviceId = crypto.randomUUID();

    const secondDeviceLogin = await signIn(
        env.BLINQ_DB,
        usernameA,
        'password123',
        {
            deviceId: secondDeviceId,
            platform: 'android',
            deviceName: 'Second Device'
        }
    );

    expect(secondDeviceLogin.ok).toBe(true);

    if (!secondDeviceLogin.ok) {
        throw new Error('Second device login failed.');
    }

    const responseB = await SELF.fetch(
        'https://example.com/ws',
        {
            headers: {
                'Upgrade': 'websocket',
                'Authorization': 'Bearer ' + signupB.token
            }
        }
    );

    expect(responseB.status).toBe(101);

    const socketB = responseB.webSocket!;
    socketB.accept();

    const presenceQueue: any[] = [];
    let presenceResolver: ((value: any) => void) | null = null;

    socketB.addEventListener('message', (event) => {
        const data = JSON.parse(event.data as string);

        if (data.type !== 'presence') {
            return;
        }

        if (presenceResolver) {
            const resolve = presenceResolver;
            presenceResolver = null;
            resolve(data);
        } else {
            presenceQueue.push(data);
        }
    });

    const waitForPresence = (): Promise<any> => {
        if (presenceQueue.length > 0) {
            return Promise.resolve(presenceQueue.shift());
        }

        return new Promise((resolve) => {
            presenceResolver = resolve;
        });
    };

    const responseA1 = await SELF.fetch(
        'https://example.com/ws',
        {
            headers: {
                'Upgrade': 'websocket',
                'Authorization': 'Bearer ' + signupA.token
            }
        }
    );

    expect(responseA1.status).toBe(101);

    const socketA1 = responseA1.webSocket!;
    socketA1.accept();

    await waitForPresence();

    const responseA2 = await SELF.fetch(
        'https://example.com/ws',
        {
            headers: {
                'Upgrade': 'websocket',
                'Authorization': 'Bearer ' + secondDeviceLogin.token
            }
        }
    );

    expect(responseA2.status).toBe(101);

    const socketA2 = responseA2.webSocket!;
    socketA2.accept();

    await waitForPresence();

    try {
        const firstDisconnect = waitForPresence();

        socketA1.close();

        const afterFirstDisconnect = await firstDisconnect;

        expect(afterFirstDisconnect.user.id).toBe(userA!.id);
        expect(afterFirstDisconnect.user.status).not.toBe('Offline');

        const lastDisconnect = waitForPresence();

        socketA2.close();

        const afterLastDisconnect = await lastDisconnect;

        expect(afterLastDisconnect.user.id).toBe(userA!.id);
        expect(afterLastDisconnect.user.status).toBe('Offline');
    } finally {
        socketA1.close();
        socketA2.close();
        socketB.close();
    }
});

it('delivers pending messages after reconnect and accepts device acknowledgment', async () => {
    const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const senderUsername = 'offline_sender_' + suffix;
    const recipientUsername = 'offline_recipient_' + suffix;
    const recipientDeviceId = crypto.randomUUID();

    const sender = await signUp(env.BLINQ_DB, {
        username: senderUsername,
        password: 'password123',
        deviceId: crypto.randomUUID()
    });

    const recipient = await signUp(env.BLINQ_DB, {
        username: recipientUsername,
        password: 'password123',
        deviceId: recipientDeviceId
    });

    expect(sender.ok).toBe(true);
    expect(recipient.ok).toBe(true);

    if (!sender.ok || !recipient.ok) {
        throw new Error('Test account creation failed.');
    }

    const saved = await saveMessage(env.BLINQ_DB, {
        senderUserId: sender.user.id,
        recipientUserId: recipient.user.id,
        clientMessageId: crypto.randomUUID(),
        payloadHash: 'offline-delivery-test',
        kind: 'text',
        body: 'Hello after reconnect!',
        isHtml: false,
        fileName: '',
        mimeType: '',
        imageId: '',
        size: 0
    });

    expect(saved.ok).toBe(true);

    if (!saved.ok) {
        throw new Error('Test message could not be saved.');
    }

    const response = await SELF.fetch(
        'https://example.com/ws',
        {
            headers: {
                'Upgrade': 'websocket',
                'Authorization': 'Bearer ' + recipient.token
            }
        }
    );

    expect(response.status).toBe(101);
    expect(response.webSocket).toBeTruthy();

    const socket = response.webSocket!;
    socket.accept();

    try {
        const receivedMessage = new Promise<any>((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('Pending message was not delivered.'));
            }, 3000);

            socket.addEventListener('message', (event) => {
                const data = JSON.parse(event.data as string);

                if (
                    data.type === 'message' &&
                    data.message?.id === saved.messageId
                ) {
                    clearTimeout(timeout);
                    resolve(data);
                }
            });
        });

        const delivered = await receivedMessage;

        expect(delivered.message.body).toBe('Hello after reconnect!');
        expect(delivered.fromUser.blinqId).toBe(
            senderUsername + '@blinqm.net'
        );

        const acknowledgment = new Promise<any>((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('Message acknowledgment timed out.'));
            }, 3000);

            socket.addEventListener('message', (event) => {
                const data = JSON.parse(event.data as string);

                if (
                    data.type === 'messageAcknowledged' &&
                    data.messageId === saved.messageId
                ) {
                    clearTimeout(timeout);
                    resolve(data);
                }
            });
        });

        socket.send(JSON.stringify({
            type: 'messageAcknowledgment',
            messageId: saved.messageId
        }));

        const acknowledged = await acknowledgment;

        expect(acknowledged.ok).toBe(true);

        const storedMessage = await env.BLINQ_DB.prepare(
            'SELECT id FROM queued_messages WHERE id = ?'
        ).bind(saved.messageId).first();

        expect(storedMessage).toBeNull();
    } finally {
        socket.close();
    }
});
});
