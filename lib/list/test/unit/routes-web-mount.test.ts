/**
 * routes-web-mount.test.ts — smoke test that mountListWeb wires up without
 * throwing and produces a working Hono app.
 *
 * mountListWeb calls resetSurfaces / registerSurface / mountAll (eloquentsurfaces)
 * and serveStatic (@hono/node-server). The test supplies an empty
 * distributionDirs so loadDistributions skips any filesystem reads. The
 * goal is to lock the "mount doesn't explode" contract; agent-readable-HTML
 * specifics are already covered by web-shells.test.ts.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { mountListWeb } from "../../src/web/mount.js";

describe("mountListWeb — wire-up smoke", () => {
  it("mounts without throwing when distributionDirs is empty", () => {
    const app = new Hono();
    expect(() => {
      mountListWeb(app, {
        baseUrl: "http://localhost:3000",
        distributionDirs: {}, // no real dirs — loadDistributions skips gracefully
      });
    }).not.toThrow();
  });

  it("app responds after mounting (not completely broken)", async () => {
    const app = new Hono();
    mountListWeb(app, {
      baseUrl: "http://localhost:3000",
      distributionDirs: {},
    });

    // The mounted app should handle requests (the surfaces framework registers
    // routes at mountAll time; a missing index.html causes a graceful fallback,
    // not a crash).  We expect any HTTP response — 200, 404, or a surfaces
    // 404-style body — as long as the request completes without throwing.
    const res = await app.fetch(new Request("http://localhost:3000/"));
    expect(res.status).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(600);
  });
});
