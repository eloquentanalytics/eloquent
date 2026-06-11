/**
 * Vitest setup: dummy env so importing src modules (which read config.ts
 * at module load) never throws in tests. Every value is fake; the auth
 * adoption tests inject all real dependencies through createModelsApp's
 * deps, never through env.
 */

process.env.DATABASE_URL ??=
  "postgresql://models:models@localhost:5432/dial_test";
process.env.ACCOUNT_BASE_URL ??= "http://account.test:4000";
process.env.ACCOUNT_API_KEY ??= "eqk-test-account-key";
process.env.ELOQUENT_API_KEY ??= "eqk-master-key";
process.env.AUTH0_DOMAIN ??= "models-test.auth0.com";
process.env.AUTH0_CLIENT_ID ??= "models-test-client";
process.env.AUTH0_CLIENT_SECRET ??= "models-test-client-secret";
process.env.AUTH0_SECRET ??=
  "models-test-seal-secret-0123456789abcdef0123456789abcdef";
