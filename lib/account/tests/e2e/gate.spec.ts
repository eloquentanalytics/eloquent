/**
 * gate.spec.ts — unauthenticated browser arrives at /app/ and is bounced
 * through /api/auth/login to the real Auth0 /authorize endpoint.
 *
 * We don't drive the Auth0 leg (no fake tenant credentials). We just assert
 * the first hop lands at the right URL and carries the expected OAuth params.
 */

import { test, expect } from "@playwright/test";

test.describe("web gate (unauthenticated)", () => {
  test("/app/ redirects to /api/auth/login with returnTo preserved", async ({
    request,
  }) => {
    // maxRedirects: 0 keeps Playwright from following the 302 so we can
    // inspect the Location header directly.
    const res = await request.get("/app/", { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    const loc = res.headers()["location"] ?? "";
    expect(loc).toContain("/api/auth/login");
    expect(loc).toContain("returnTo=%2Fapp%2F");
  });

  test("/api/auth/login redirects to Auth0 /authorize with client_id + state cookie", async ({
    request,
  }) => {
    const res = await request.get("/api/auth/login", { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    const loc = res.headers()["location"] ?? "";
    expect(loc).toMatch(/^https:\/\/auth\.eloquentanalytics\.com\/authorize\?/);
    expect(loc).toContain("client_id=");
    expect(loc).toContain("response_type=code");
    // The CSRF state cookie must accompany the redirect — the callback
    // refuses to seal a session if it can't match against this.
    const setCookie = res.headers()["set-cookie"] ?? "";
    expect(setCookie).toContain("oauth_state=");
  });

  test("end-to-end browser navigation from /app/ lands at auth.eloquentanalytics.com/authorize", async ({
    page,
  }) => {
    // Block the outbound Auth0 request so the test does not depend on the
    // real tenant being reachable; we only care that the browser navigated
    // there. The route handler aborts before any network hop completes.
    await page.route("**/auth.eloquentanalytics.com/**", (route) =>
      route.abort(),
    );

    const navResult = await page
      .goto("/app/", { waitUntil: "commit" })
      .catch(() => null);
    // The aborted navigation will reject; the URL the browser tried to
    // commit to is what we want to assert on. Pull it off page.url().
    const finalUrl = navResult ? page.url() : page.url();
    expect(finalUrl).toContain("auth.eloquentanalytics.com/authorize");
  });
});
