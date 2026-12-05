
const ITERATIONS = 120000;
const HASH_LENGTH = 32;

function toHex(bytes: Uint8Array): string {
    return Array.from(bytes)
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}

export async function hashPassword(
    password: string,
    existingSalt?: string
): Promise<{ salt: string; hash: string }> {
    let salt = existingSalt;

    if (!salt) {
        const randomBytes = crypto.getRandomValues(
            new Uint8Array(16)
        );

        salt = toHex(randomBytes);
    }

    const encoder = new TextEncoder();

    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(String(password)),
        "PBKDF2",
        false,
        ["deriveBits"]
    );

    const derivedBits = await crypto.subtle.deriveBits(
        {
            name: "PBKDF2",
            salt: encoder.encode(salt),
            iterations: ITERATIONS,
            hash: "SHA-256"
        },
        key,
        HASH_LENGTH * 8
    );

    return {
        salt,
        hash: toHex(new Uint8Array(derivedBits))
    };
}

export async function verifyPassword(
    password: string,
    salt: string,
    expectedHash: string
): Promise<boolean> {
    const result = await hashPassword(password, salt);

    if (result.hash.length !== expectedHash.length) {
        return false;
    }

    let difference = 0;

    for (let i = 0; i < result.hash.length; i++) {
        difference |= result.hash.charCodeAt(i) ^
            expectedHash.charCodeAt(i);
    }

    return difference === 0;
}
