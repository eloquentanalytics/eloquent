/**
 * Task 21 — web-smoke-matrix.test.ts
 *
 * Table-driven matrix that documents the auth gate's expected behavior at a
 * glance. Each row pins the canonical path + UA + auth combo to a status
 * code; gate-driven 302s are additionally checked for a Location header
 * pointing at /api/auth/login.
 *
 * The `/?view=human` row deserves a comment. SPEC §13.5 mounts the web gate
 * BEFORE the surfaces mount that owns `GET /`. So even though `?view=human`
 * is a stock surfaces fallback, the gate runs first and redirects an
 * unauthenticated visitor straight to OAuth, never letting the surfaces
 * homepage see the `view=human` query. We assert that explicitly here.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token === "string" && token.startsWith("eqk-valid-")) {
      return { specialistId: "spec-id-1", email: "u@e.co" };
    }
    return null;
  }),
}));

vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async () => ({
    specialist: { id: "spec-id-1", email: "u@e.co" },
    isNew: false,
  })),
}));

import {
  buildApp,
  fetchApp,
  bake,
  TEST_SESSION,
  cookieHeader,
  VALID_BEARER,
  BAD_BEARER,
  CURL_UA,
  BROWSER_UA,
} from "./_setup.js";

type AuthKind = "none" | "session" | "bearer-valid" | "bearer-bad";

interface Row {
  path: string;
  ua: "curl" | "browser" | "any";
  auth: AuthKind;
  expected: number;
  /** When true, the response should redirect into the OAuth login route. */
  expectsLoginLocation?: boolean;
  note?: string;
}

const ROWS: Row[] = [
  { path: "/", ua: "browser", auth: "none", expected: 302, expectsLoginLocation: true },
  { path: "/", ua: "browser", auth: "session", expected: 200 },
  { path: "/", ua: "curl", auth: "bearer-valid", expected: 200 },
  { path: "/", ua: "curl", auth: "bearer-bad", expected: 401 },
  { path: "/app/", ua: "browser", auth: "none", expected: 302, expectsLoginLocation: true },
  { path: "/app/", ua: "browser", auth: "session", expected: 200 },
  { path: "/app/", ua: "browser", auth: "bearer-valid", expected: 200 },
  // The gate matches the PATH only (not the query). `/?view=human` has
  // path === "/" so the gate fires and an unauth'd visitor is redirected.
  // This is the documented choice in SPEC §13.5 — the gate runs before the
  // surfaces mount that owns the `view=human` fallback.
  {
    path: "/?view=human",
    ua: "browser",
    auth: "none",
    expected: 302,
    expectsLoginLocation: true,
    note: "gate runs before the surfaces mount; view=human fallback never reached",
  },
  { path: "/health", ua: "any", auth: "none", expected: 200 },
  { path: "/api/surfaces", ua: "any", auth: "none", expected: 200 },
  { path: "/robots.txt", ua: "any", auth: "none", expected: 200 },
];

async function fetchRow(row: Row): Promise<Response> {
  const app = buildApp();
  const headers: Record<string, string> = {};
  if (row.ua === "curl") headers["User-Agent"] = CURL_UA;
  else if (row.ua === "browser") headers["User-Agent"] = BROWSER_UA;

  if (row.auth === "bearer-valid") {
    headers.Authorization = `Bearer ${VALID_BEARER}`;
  } else if (row.auth === "bearer-bad") {
    headers.Authorization = `Bearer ${BAD_BEARER}`;
  } else if (row.auth === "session") {
    const sealed = await bake(TEST_SESSION);
    headers.Cookie = cookieHeader({ eq_account_session: sealed });
  }

  return fetchApp(app, row.path, { headers });
}

describe("web smoke matrix", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(ROWS)(
    "$path (ua=$ua, auth=$auth) -> $expected",
    async (row) => {
      const res = await fetchRow(row);
      expect(res.status).toBe(row.expected);
      if (row.expectsLoginLocation) {
        const loc = res.headers.get("Location") ?? "";
        expect(loc.startsWith("/api/auth/login")).toBe(true);
      }
    },
  );
});
