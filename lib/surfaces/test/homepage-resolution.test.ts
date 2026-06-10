/**
 * Tests for the three-tier homepage resolution chain (trinity D4): a prebuilt
 * distribution in config.distributions beats an override renderer beats the
 * stock fallback. Spec: website.md §Three-tier homepage resolution.
 *
 * createSurfacesApp always installs renderAgentHomepage / renderHumanHomepage
 * as overrides, so a prebuilt distribution must visibly win over those.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSurfacesApp } from "../src/app.js";

const DISTRIBUTION_MARKER = "<!--PREBUILT-DISTRIBUTION-MARKER-->";
const OVERRIDE_FINGERPRINT = "self-referential deployment";

describe("three-tier homepage resolution", () => {
  it("override beats stock when no distribution is provided", async () => {
    const app = createSurfacesApp({
      serviceName: "Test",
      baseUrl: "http://test.local",
      contact: "ops@test.local",
    });

    const res = await app.request("/");
    expect(res.status).toBe(200);
    const html = await res.text();
    // renderAgentHomepage is installed as override and produces this fingerprint.
    expect(html).toContain(OVERRIDE_FINGERPRINT);
  });

  it("distribution beats override when distributionDirs is provided", async () => {
    const dir = mkdtempSync(join(tmpdir(), "surfaces-dist-"));
    writeFileSync(
      join(dir, "index.html"),
      `<!doctype html>${DISTRIBUTION_MARKER}<title>prebuilt</title>`,
    );

    const app = createSurfacesApp(
      {
        serviceName: "Test",
        baseUrl: "http://test.local",
        contact: "ops@test.local",
      },
      { distributionDirs: { agent: dir } },
    );

    const res = await app.request("/");
    expect(res.status).toBe(200);
    const html = await res.text();
    // The prebuilt distribution's marker MUST appear, and the override's
    // fingerprint MUST NOT — confirming distribution wins precedence.
    expect(html).toContain(DISTRIBUTION_MARKER);
    expect(html).not.toContain(OVERRIDE_FINGERPRINT);
  });

  it("human shell also resolves through distribution > override", async () => {
    const dir = mkdtempSync(join(tmpdir(), "surfaces-dist-human-"));
    writeFileSync(
      join(dir, "index.html"),
      `<!doctype html>${DISTRIBUTION_MARKER}<title>prebuilt human</title>`,
    );

    const app = createSurfacesApp(
      {
        serviceName: "Test",
        baseUrl: "http://test.local",
        contact: "ops@test.local",
      },
      { distributionDirs: { human: dir } },
    );

    const res = await app.request("/app/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(DISTRIBUTION_MARKER);
  });
});
