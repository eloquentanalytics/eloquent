/**
 * fetch-bridge-encoding.test.ts — SPEC §5.2 step 5 encoding contract.
 *
 * Verifies that the fetch bridge:
 *   (a) base64-encodes binary responses and sets encoding: "base64"
 *   (b) returns text responses as-is and sets encoding: "utf-8"
 *
 * No real network/DNS happens: hostFetch and dnsLookup are both injected.
 * The request URL host (93.184.216.34 — the real IP of example.com) passes
 * the SSRF check because it is a public, non-private address.
 */

import { describe, it, expect } from "vitest";
import { createFetchBridge } from "../src/lib/fetch-bridge.js";

// A dnsLookup stub that reports a safe public IP so SSRF never fires.
const publicDnsLookup = async (_hostname: string): Promise<string[]> => [
  "93.184.216.34",
];

describe("fetch bridge — encoding (SPEC §5.2 step 5)", () => {
  it("base64-encodes a binary response (image/png) and sets encoding: base64", async () => {
    const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]);

    const hostFetch = async (_url: string, _init?: RequestInit) =>
      new Response(bytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      });

    const bridge = createFetchBridge({
      definitionId: "test-def",
      timeoutMs: 5_000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicDnsLookup,
    });

    const result = (await bridge("https://93.184.216.34/image.png")) as {
      status: number;
      statusText: string;
      headers: Record<string, string>;
      body: string;
      encoding: string;
    };

    const expectedBase64 = Buffer.from(bytes).toString("base64");
    expect(result.encoding).toBe("base64");
    expect(result.body).toBe(expectedBase64);
    expect(result.status).toBe(200);
  });

  it("base64-encodes application/octet-stream and sets encoding: base64", async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x01]);

    const hostFetch = async (_url: string, _init?: RequestInit) =>
      new Response(bytes, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });

    const bridge = createFetchBridge({
      definitionId: "test-def",
      timeoutMs: 5_000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicDnsLookup,
    });

    const result = (await bridge("https://93.184.216.34/data.bin")) as {
      body: string;
      encoding: string;
    };

    const expectedBase64 = Buffer.from(bytes).toString("base64");
    expect(result.encoding).toBe("base64");
    expect(result.body).toBe(expectedBase64);
  });

  it("returns text and encoding: utf-8 for application/json", async () => {
    const json = '{"hello":"world"}';

    const hostFetch = async (_url: string, _init?: RequestInit) =>
      new Response(json, {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });

    const bridge = createFetchBridge({
      definitionId: "test-def",
      timeoutMs: 5_000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicDnsLookup,
    });

    const result = (await bridge("https://93.184.216.34/api")) as {
      body: string;
      encoding: string;
    };

    expect(result.encoding).toBe("utf-8");
    expect(result.body).toBe(json);
  });

  it("returns text and encoding: utf-8 for text/html", async () => {
    const html = "<h1>Hello</h1>";

    const hostFetch = async (_url: string, _init?: RequestInit) =>
      new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });

    const bridge = createFetchBridge({
      definitionId: "test-def",
      timeoutMs: 5_000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicDnsLookup,
    });

    const result = (await bridge("https://93.184.216.34/page")) as {
      body: string;
      encoding: string;
    };

    expect(result.encoding).toBe("utf-8");
    expect(result.body).toBe(html);
  });

  it("returns text and encoding: utf-8 for application/xml", async () => {
    const xml = "<root><item>1</item></root>";

    const hostFetch = async (_url: string, _init?: RequestInit) =>
      new Response(xml, {
        status: 200,
        headers: { "content-type": "application/xml" },
      });

    const bridge = createFetchBridge({
      definitionId: "test-def",
      timeoutMs: 5_000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicDnsLookup,
    });

    const result = (await bridge("https://93.184.216.34/feed")) as {
      body: string;
      encoding: string;
    };

    expect(result.encoding).toBe("utf-8");
    expect(result.body).toBe(xml);
  });

  it("returns text and encoding: utf-8 for application/ld+json (+json suffix)", async () => {
    const ld = '{"@context":"https://schema.org"}';

    const hostFetch = async (_url: string, _init?: RequestInit) =>
      new Response(ld, {
        status: 200,
        headers: { "content-type": "application/ld+json" },
      });

    const bridge = createFetchBridge({
      definitionId: "test-def",
      timeoutMs: 5_000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicDnsLookup,
    });

    const result = (await bridge("https://93.184.216.34/ld")) as {
      body: string;
      encoding: string;
    };

    expect(result.encoding).toBe("utf-8");
    expect(result.body).toBe(ld);
  });

  it("base64-encodes a response with no content-type header and sets encoding: base64", async () => {
    const bytes = new Uint8Array([0x00, 0x01]);

    const hostFetch = async (_url: string, _init?: RequestInit) =>
      new Response(bytes, {
        status: 200,
        // No content-type header
      });

    const bridge = createFetchBridge({
      definitionId: "test-def",
      timeoutMs: 5_000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicDnsLookup,
    });

    const result = (await bridge("https://93.184.216.34/unknown")) as {
      body: string;
      encoding: string;
    };

    const expectedBase64 = Buffer.from(bytes).toString("base64");
    expect(result.encoding).toBe("base64");
    expect(result.body).toBe(expectedBase64);
  });

  it("base64-encodes application/pdf and sets encoding: base64", async () => {
    // Minimal PDF header bytes
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // %PDF

    const hostFetch = async (_url: string, _init?: RequestInit) =>
      new Response(bytes, {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });

    const bridge = createFetchBridge({
      definitionId: "test-def",
      timeoutMs: 5_000,
      nodeEnv: "production",
      hostFetch,
      dnsLookup: publicDnsLookup,
    });

    const result = (await bridge("https://93.184.216.34/doc.pdf")) as {
      body: string;
      encoding: string;
    };

    const expectedBase64 = Buffer.from(bytes).toString("base64");
    expect(result.encoding).toBe("base64");
    expect(result.body).toBe(expectedBase64);
  });
});
