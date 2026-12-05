import { env, applyD1Migrations } from "cloudflare:test";

const testEnv = env as unknown as {
    BLINQ_DB: D1Database;
    TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};

await applyD1Migrations(
    testEnv.BLINQ_DB,
    testEnv.TEST_MIGRATIONS
);