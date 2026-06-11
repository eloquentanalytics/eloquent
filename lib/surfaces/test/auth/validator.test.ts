/**
 * Tests for §3.1–3.2 KeyValidator contract.
 *
 * RED until lib/surfaces/src/auth/index.js lands.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createKeyValidator,
  hashKey,
} from "../../src/auth/index.js";
import { createFakeSql } from "./_fake-sql.js";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function makeValidRow(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "key-1",
    specialist_id: "spec-1",
    revoked_at: null,
    expires_at: null,
    email: "owner@example.com",
    specialist_disabled_at: null,
    owner_disabled_at: null,
    ...overrides,
  };
}

function makeServiceKeyRow(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "svc-key-1",
    specialist_id: null,
    revoked_at: null,
    expires_at: null,
    email: null,
    specialist_disabled_at: null,
    owner_disabled_at: null,
    ...overrides,
  };
}

const VALID_TOKEN = "eqk-" + "a".repeat(43);
const MASTER_KEY = "eqk-" + "m".repeat(43);

// ---------------------------------------------------------------------------
// §3.2 — LEFT JOIN: service-key acceptance (specialist_id IS NULL)
// ---------------------------------------------------------------------------
describe("KeyValidator — service-key (specialist_id null) validates via LEFT JOIN", () => {
  it("returns AuthResult with specialistId null for a service key", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeServiceKeyRow()]);
    const v = createKeyValidator({ db: sql });
    const result = await v.validate(VALID_TOKEN);
    expect(result).not.toBeNull();
    expect(result?.specialistId).toBeNull();
    expect(result?.isMaster).toBe(false);
    expect(result?.method).toBe("bearer");
  });
});

// ---------------------------------------------------------------------------
// §3.2 — gates all collapse to null
// ---------------------------------------------------------------------------
describe("KeyValidator — gate collapses", () => {
  it("returns null for no row", async () => {
    const { sql } = createFakeSqlHelper();
    const v = createKeyValidator({ db: sql });
    const result = await v.validate(VALID_TOKEN);
    expect(result).toBeNull();
  });

  it("returns null when revoked_at is set", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow({ revoked_at: new Date().toISOString() })]);
    const v = createKeyValidator({ db: sql });
    expect(await v.validate(VALID_TOKEN)).toBeNull();
  });

  it("returns null when expires_at <= now", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    const past = new Date(Date.now() - 1000).toISOString();
    setDefault([makeValidRow({ expires_at: past })]);
    const v = createKeyValidator({ db: sql });
    expect(await v.validate(VALID_TOKEN)).toBeNull();
  });

  it("returns null when specialist is disabled", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow({ specialist_disabled_at: new Date().toISOString() })]);
    const v = createKeyValidator({ db: sql });
    expect(await v.validate(VALID_TOKEN)).toBeNull();
  });

  it("returns null when owner is disabled (only when specialist_id non-null)", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow({ owner_disabled_at: new Date().toISOString() })]);
    const v = createKeyValidator({ db: sql });
    expect(await v.validate(VALID_TOKEN)).toBeNull();
  });

  it("does NOT return null for owner disabled when specialist_id is null (service key)", async () => {
    // When specialist_id is null, owner_disabled_at gate does not apply
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeServiceKeyRow({ owner_disabled_at: new Date().toISOString() })]);
    const v = createKeyValidator({ db: sql });
    const result = await v.validate(VALID_TOKEN);
    expect(result).not.toBeNull();
    expect(result?.specialistId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §3.2 — master-key bypass
// ---------------------------------------------------------------------------
describe("KeyValidator — master-key bypass", () => {
  it("returns master AuthResult when token matches masterKey", async () => {
    const { sql } = createFakeSqlHelper();
    const v = createKeyValidator({ db: sql, masterKey: MASTER_KEY });
    const result = await v.validate(MASTER_KEY);
    expect(result).not.toBeNull();
    expect(result?.isMaster).toBe(true);
    expect(result?.isOwner).toBe(true);
    expect(result?.method).toBe("master");
  });

  it("does NOT query the DB for master key (bypasses DB entirely)", async () => {
    const { sql } = createFakeSqlHelper();
    const v = createKeyValidator({ db: sql, masterKey: MASTER_KEY });
    await v.validate(MASTER_KEY);
    expect(sql.calls.length).toBe(0);
  });

  it("masterKey undefined means no bypass (non-matching token fails as bearer)", async () => {
    const { sql } = createFakeSqlHelper();
    const v = createKeyValidator({ db: sql /* no masterKey */ });
    const result = await v.validate(MASTER_KEY); // same string but no bypass configured
    expect(result).toBeNull(); // no DB row → null
  });

  it("empty string masterKey means NO bypass (never matches empty-string comparison)", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([]);
    // masterKey: "" must NOT enable master bypass
    const v = createKeyValidator({ db: sql, masterKey: "" });
    const result = await v.validate("");
    // prefix guard fires first (no "eqk-" prefix) → null without DB call
    expect(result).toBeNull();
  });

  it("masterCallerSpecialistId appears in result.specialistId for master key", async () => {
    const { sql } = createFakeSqlHelper();
    const v = createKeyValidator({
      db: sql,
      masterKey: MASTER_KEY,
      masterCallerSpecialistId: "complete-spec-id",
    });
    const result = await v.validate(MASTER_KEY);
    expect(result?.specialistId).toBe("complete-spec-id");
  });

  it("masterCallerSpecialistId null yields specialistId null for master", async () => {
    const { sql } = createFakeSqlHelper();
    const v = createKeyValidator({
      db: sql,
      masterKey: MASTER_KEY,
      masterCallerSpecialistId: null,
    });
    const result = await v.validate(MASTER_KEY);
    expect(result?.specialistId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §3.2 — prefix guard skips DB
// ---------------------------------------------------------------------------
describe("KeyValidator — prefix guard skips DB", () => {
  it("tokens without eqk- prefix are rejected without calling the DB", async () => {
    const { sql } = createFakeSqlHelper();
    const v = createKeyValidator({ db: sql });
    const result = await v.validate("sk-openai-12345");
    expect(result).toBeNull();
    expect(sql.calls.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// §3.2 — AuthResult shape on success
// ---------------------------------------------------------------------------
describe("KeyValidator — AuthResult shape on success", () => {
  it("returns correct fields for a specialist key", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow({ specialist_id: "spec-1", email: "a@b.com" })]);
    const v = createKeyValidator({ db: sql });
    const result = await v.validate(VALID_TOKEN);
    expect(result).toMatchObject({
      specialistId: "spec-1",
      email: "a@b.com",
      isMaster: false,
      method: "bearer",
    });
    // isOwner = owner_id === null (specialists with no owner are owners)
    // The row has owner_id undefined/null → isOwner true for owner specialists
    // The spec says isOwner = owner_id === null
    expect(typeof result?.isOwner).toBe("boolean");
  });
});

// ---------------------------------------------------------------------------
// §3.2 — cache TTL
// ---------------------------------------------------------------------------
describe("KeyValidator — cache TTL", () => {
  it("cache off by default: each call hits the DB", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow()]);
    const v = createKeyValidator({ db: sql /* no cacheTtlMs */ });
    await v.validate(VALID_TOKEN);
    await v.validate(VALID_TOKEN);
    // Two DB calls
    expect(sql.calls.length).toBe(2);
  });

  it("with cacheTtlMs > 0: second call within TTL does NOT hit DB", async () => {
    vi.useFakeTimers();
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow()]);
    const v = createKeyValidator({ db: sql, cacheTtlMs: 60_000 });
    await v.validate(VALID_TOKEN);
    await v.validate(VALID_TOKEN);
    expect(sql.calls.length).toBe(1); // cache hit
    vi.useRealTimers();
  });

  it("with cacheTtlMs > 0: call after TTL expires hits DB again", async () => {
    vi.useFakeTimers();
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow()]);
    const v = createKeyValidator({ db: sql, cacheTtlMs: 60_000 });
    await v.validate(VALID_TOKEN);
    vi.advanceTimersByTime(61_000);
    await v.validate(VALID_TOKEN);
    expect(sql.calls.length).toBe(2); // cache expired
    vi.useRealTimers();
  });

  it("cache clears on revoke: call after revoke hits DB", async () => {
    vi.useFakeTimers();
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow()]);
    const v = createKeyValidator({ db: sql, cacheTtlMs: 60_000 });
    await v.validate(VALID_TOKEN);
    expect(sql.calls.length).toBe(1);
    // clear cache (called by AccountClient on revoke)
    v.clearCache();
    await v.validate(VALID_TOKEN);
    expect(sql.calls.length).toBe(2);
    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// §3.2 — onValidKey fired
// ---------------------------------------------------------------------------
describe("KeyValidator — onValidKey hook", () => {
  it("calls onValidKey with the key hash after successful validation", async () => {
    const { sql, setDefault } = createFakeSqlHelper();
    setDefault([makeValidRow()]);
    const fired: string[] = [];
    const v = createKeyValidator({
      db: sql,
      onValidKey: (hash) => { fired.push(hash); },
    });
    await v.validate(VALID_TOKEN);
    expect(fired.length).toBe(1);
    expect(fired[0]).toBe(hashKey(VALID_TOKEN));
  });

  it("does not call onValidKey when validation fails (no row)", async () => {
    const { sql } = createFakeSqlHelper();
    const fired: string[] = [];
    const v = createKeyValidator({
      db: sql,
      onValidKey: (hash) => { fired.push(hash); },
    });
    await v.validate(VALID_TOKEN);
    expect(fired.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// helper factory
// ---------------------------------------------------------------------------
function createFakeSqlHelper() {
  const sql = createFakeSql();
  return {
    sql,
    setDefault: (rows: unknown[]) => sql.setDefault(rows),
  };
}
