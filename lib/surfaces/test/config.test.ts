/**
 * Tests for src/config.ts (trinity D3). Covers env parsing defaults and
 * overrides, plus the toSurfacesConfig adapter. The ServiceModule contract
 * (spec/website.md §ServiceModule) promises these four env vars are read with
 * sensible defaults.
 */

import { describe, expect, it } from "vitest";
import { parseEnv, toSurfacesConfig } from "../src/config.js";

describe("parseEnv", () => {
  it("returns documented defaults when env is empty", () => {
    const parsed = parseEnv({} as NodeJS.ProcessEnv);
    expect(parsed.port).toBe(3000);
    expect(parsed.baseUrl).toBe("http://localhost:3000");
    expect(parsed.serviceName).toBe("Eloquent Surfaces");
    expect(parsed.contact).toBe("ops@eloquentanalytics.com");
  });

  it("derives baseUrl default from PORT when PORT is overridden", () => {
    const parsed = parseEnv({ PORT: "8080" } as NodeJS.ProcessEnv);
    expect(parsed.port).toBe(8080);
    expect(parsed.baseUrl).toBe("http://localhost:8080");
  });

  it("honors explicit BASE_URL even when PORT is set", () => {
    const parsed = parseEnv({
      PORT: "8080",
      BASE_URL: "https://surfaces.eloquentanalytics.com",
    } as NodeJS.ProcessEnv);
    expect(parsed.baseUrl).toBe("https://surfaces.eloquentanalytics.com");
  });

  it("reads SERVICE_NAME and CONTACT overrides", () => {
    const parsed = parseEnv({
      SERVICE_NAME: "Test Catalog",
      CONTACT: "test@example.com",
    } as NodeJS.ProcessEnv);
    expect(parsed.serviceName).toBe("Test Catalog");
    expect(parsed.contact).toBe("test@example.com");
  });
});

describe("toSurfacesConfig", () => {
  it("maps env config into SurfacesConfig shape", () => {
    const config = toSurfacesConfig({
      port: 3000,
      baseUrl: "http://test.local",
      serviceName: "Test Service",
      contact: "ops@test.local",
    });
    expect(config.serviceName).toBe("Test Service");
    expect(config.baseUrl).toBe("http://test.local");
    expect(config.contact).toBe("ops@test.local");
  });
});
