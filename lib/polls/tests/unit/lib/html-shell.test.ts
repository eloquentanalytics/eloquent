import { describe, it, expect } from "vitest";
import { escapeHtml, pageShell, htmlResponse, TW_HEAD } from "../../../src/lib/html-shell.js";

describe("escapeHtml", () => {
  it("escapes &, <, >, and double quotes", () => {
    expect(escapeHtml('&<>"')).toBe("&amp;&lt;&gt;&quot;");
  });

  it("passes through safe strings unchanged", () => {
    expect(escapeHtml("hello world")).toBe("hello world");
  });

  it("handles empty string", () => {
    expect(escapeHtml("")).toBe("");
  });
});

describe("TW_HEAD", () => {
  it("includes Tailwind CDN script", () => {
    expect(TW_HEAD).toContain("cdn.tailwindcss.com");
  });

  it("includes viewport meta tag", () => {
    expect(TW_HEAD).toContain('name="viewport"');
  });

  it("includes style.css link", () => {
    expect(TW_HEAD).toContain("/static/css/style.css");
  });
});

describe("pageShell", () => {
  it("produces valid HTML with title and canonical URL", () => {
    const html = pageShell({
      title: "Test Page",
      description: "A test description",
      canonicalPath: "/test",
      body: "<main>Hello</main>",
    });
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("<title>Test Page</title>");
    expect(html).toContain('rel="canonical"');
    expect(html).toContain("/test");
    expect(html).toContain("<main>Hello</main>");
  });

  it("escapes title and description", () => {
    const html = pageShell({
      title: '<script>alert("xss")</script>',
      description: 'foo "bar" <baz>',
      canonicalPath: "/safe",
      body: "",
    });
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
  });

  it("includes site header mount and scripts", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
    });
    expect(html).toContain("ep-site-header-mount");
    expect(html).toContain("site-header.js");
    expect(html).toContain("site-header-boot.js");
  });

  it("includes extraHead when provided", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
      extraHead: '<meta property="og:type" content="website">',
    });
    expect(html).toContain('og:type');
  });

  it("includes ?human=true in canonical URL when mode is human", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/surfaces",
      body: "",
      mode: "human",
    });
    expect(html).toContain('href="http://localhost:3000/surfaces?human=true"');
  });

  it("has clean canonical URL when mode is agent", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
      mode: "agent",
    });
    expect(html).toMatch(/href="http:\/\/localhost:3000\/"/);
    expect(html).not.toContain("human=true");
  });

  it("has clean canonical URL when mode is not provided", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
    });
    expect(html).not.toContain("human=true");
  });

  it("adds data-page-mode attribute when mode is provided", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
      mode: "human",
    });
    expect(html).toContain('data-page-mode="human"');
  });

  it("does not add data-page-mode when mode is not provided", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
    });
    expect(html).not.toContain("data-page-mode");
  });

  it("adds dark class to html and force-dark to body when forceDark is true", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
      forceDark: true,
    });
    expect(html).toContain('<html lang="en" class="dark">');
    expect(html).toContain("force-dark");
  });

  it("does not add dark/force-dark when forceDark is false or absent", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
    });
    expect(html).toContain('<html lang="en">');
    expect(html).not.toContain("force-dark");
  });

  it("includes shared footer mount and script", () => {
    const html = pageShell({
      title: "T",
      description: "D",
      canonicalPath: "/",
      body: "",
    });
    expect(html).toContain("ep-site-footer-mount");
    expect(html).toContain("site-footer.js");
  });
});

describe("htmlResponse", () => {
  it("sets Content-Type header", () => {
    const res = htmlResponse("<p>hi</p>");
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  });

  it("defaults to status 200", () => {
    const res = htmlResponse("<p>hi</p>");
    expect(res.status).toBe(200);
  });

  it("accepts custom status", () => {
    const res = htmlResponse("<p>not found</p>", 404);
    expect(res.status).toBe(404);
  });

  it("merges custom headers", () => {
    const res = htmlResponse("<p>cached</p>", 200, {
      "Cache-Control": "public, s-maxage=300",
      "Vary": "Cookie",
    });
    expect(res.headers.get("Cache-Control")).toBe("public, s-maxage=300");
    expect(res.headers.get("Vary")).toBe("Cookie");
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  });
});
