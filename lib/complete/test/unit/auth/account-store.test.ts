import { describe, it, expect, beforeEach, vi } from "vitest";
import { AccountKeyStore } from "../../../src/auth/account-store.js";
import { AccountClient } from "../../../src/auth/account-client.js";
import type { PgLike } from "../../../src/auth/account-store.js";

/**
 * The AccountKeyStore write surface (createKey, revokeById, touchLastUsed)
 * must NOT touch account.api_keys directly — the complete role has SELECT
 * only. Writes are delegated to account over HTTP per CLAUDE.md §Auth and
 * SPEC §1.2. Reads (getByHash, listKeys) stay direct (documented hot-path
 * exception).
 *
 * These tests pin a `fetch`-mock against the configured AccountClient and
 * assert that no DB query is issued on the three write paths.
 */

interface RecordedRequest {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

function makeRecordingFetch(
  responses: Array<{ status: number; body: unknown }>,
): { fetchImpl: typeof fetch; calls: RecordedRequest[] } {
  const calls: RecordedRequest[] = [];
  let i = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body =
      init?.body != null && typeof init.body === "string"
        ? JSON.parse(init.body)
        : init?.body ?? null;
    const headersIn = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url,
      method: init?.method ?? "GET",
      body,
      headers: headersIn,
    });
    const resp = responses[i++] ?? { status: 500, body: { error: "no mock" } };
    return new Response(JSON.stringify(resp.body), {
      status: resp.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function makeNeverDb(): PgLike {
  return {
    async query() {
      throw new Error(
        "AccountKeyStore write path must not touch the DB; should be delegated over HTTP",
      );
    },
  };
}

describe("AccountKeyStore (HTTP-delegated writes)", () => {
  const BASE = "http://account:3000";
  const API_KEY = "eqk-service-test";

  let calls: RecordedRequest[];
  let client: AccountClient;
  let store: AccountKeyStore;

  function install(responses: Array<{ status: number; body: unknown }>) {
    const mock = makeRecordingFetch(responses);
    calls = mock.calls;
    client = new AccountClient({
      baseUrl: BASE,
      apiKey: API_KEY,
      fetchImpl: mock.fetchImpl,
    });
    store = new AccountKeyStore(makeNeverDb(), client);
  }

  describe("createKey", () => {
    beforeEach(() => {
      install([
        {
          status: 201,
          body: {
            id: "00000000-0000-0000-0000-0000000000aa",
            key: "eqk-issued-secret-token",
            key_prefix: "eqk-issu",
            label: "ci-label",
            specialist_id: null,
            last_used_at: null,
            revoked_at: null,
            expires_at: null,
            created_at: "2026-06-06T00:00:00.000Z",
          },
        },
      ]);
    });

    it("POSTs /api/keys on the account container with the label", async () => {
      const result = await store.createKey({ label: "ci-label" });

      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe("POST");
      expect(calls[0].url).toBe(`${BASE}/api/keys`);
      expect(calls[0].body).toEqual({ label: "ci-label" });
      expect(calls[0].headers.Authorization).toBe(`Bearer ${API_KEY}`);

      expect(result.key).toBe("eqk-issued-secret-token");
      expect(result.metadata.id).toBe("00000000-0000-0000-0000-0000000000aa");
      expect(result.metadata.label).toBe("ci-label");
      expect(result.metadata.revoked).toBe(false);
    });

    it("falls back to empty label when none is provided", async () => {
      await store.createKey();
      expect(calls[0].body).toEqual({ label: "" });
    });
  });

  describe("revokeById", () => {
    it("DELETEs /api/keys/:id on the account container", async () => {
      install([
        {
          status: 200,
          body: {
            id: "00000000-0000-0000-0000-0000000000bb",
            specialist_id: null,
            label: "revoke-me",
            last_used_at: null,
            revoked_at: "2026-06-06T00:00:01.000Z",
            expires_at: null,
            created_at: "2026-06-06T00:00:00.000Z",
          },
        },
      ]);

      const meta = await store.revokeById(
        "00000000-0000-0000-0000-0000000000bb",
      );

      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe("DELETE");
      expect(calls[0].url).toBe(
        `${BASE}/api/keys/00000000-0000-0000-0000-0000000000bb`,
      );
      expect(calls[0].headers.Authorization).toBe(`Bearer ${API_KEY}`);

      expect(meta).not.toBeNull();
      expect(meta!.id).toBe("00000000-0000-0000-0000-0000000000bb");
      expect(meta!.revoked).toBe(true);
    });

    it("returns null when account responds 404", async () => {
      install([{ status: 404, body: { error: "not found" } }]);
      const meta = await store.revokeById("missing-id");
      expect(meta).toBeNull();
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe("DELETE");
    });
  });

  describe("touchLastUsed", () => {
    it("is a no-op (account auto-touches in its own auth path)", async () => {
      install([]);
      await expect(
        store.touchLastUsed("abc123hash"),
      ).resolves.toBeUndefined();
      expect(calls).toHaveLength(0);
    });
  });

  describe("read paths stay direct", () => {
    it("getByHash queries the database, not the HTTP client", async () => {
      const mock = makeRecordingFetch([]);
      const dbCalls: Array<{ text: string; params?: unknown[] }> = [];
      const db: PgLike = {
        async query(text, params) {
          dbCalls.push({ text, params });
          return { rows: [], rowCount: 0 };
        },
      };
      const accountClient = new AccountClient({
        baseUrl: BASE,
        apiKey: API_KEY,
        fetchImpl: mock.fetchImpl,
      });
      const directStore = new AccountKeyStore(db, accountClient);
      await directStore.getByHash("some-hash");
      expect(dbCalls).toHaveLength(1);
      expect(dbCalls[0].text).toMatch(/SELECT/i);
      expect(dbCalls[0].text).toMatch(/account\.api_keys/);
      expect(mock.calls).toHaveLength(0);
    });

    it("listKeys queries the database, not the HTTP client", async () => {
      const mock = makeRecordingFetch([]);
      const dbCalls: Array<{ text: string; params?: unknown[] }> = [];
      const db: PgLike = {
        async query(text, params) {
          dbCalls.push({ text, params });
          return { rows: [], rowCount: 0 };
        },
      };
      const accountClient = new AccountClient({
        baseUrl: BASE,
        apiKey: API_KEY,
        fetchImpl: mock.fetchImpl,
      });
      const directStore = new AccountKeyStore(db, accountClient);
      await directStore.listKeys();
      expect(dbCalls).toHaveLength(1);
      expect(dbCalls[0].text).toMatch(/SELECT/i);
      expect(dbCalls[0].text).toMatch(/account\.api_keys/);
      expect(mock.calls).toHaveLength(0);
    });
  });
});
