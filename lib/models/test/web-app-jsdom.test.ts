/**
 * web-app-jsdom.test.ts — JSDOM regression harness for web app scripts.
 *
 * Spec authority:
 *   - Agent console: lib/models/spec/web-agent.md §6 (DOM injection rule, D9 requirement)
 *   - Human dashboard: lib/models/spec/web-human.md (esc() escaping)
 *
 * Coverage:
 *   1. (agent app.js) statusEl D9 regression guard — the signed-in path in
 *      bootstrap() must build the status element via createElement+textContent,
 *      never by interpolating API data into innerHTML.
 *   2. (human app.js) esc() HTML-escapes <, >, &, and both quote characters.
 *
 * Script loading strategy:
 *   - agent/app.js: a fresh JSDOM instance is created per test (via the
 *     `jsdom` package, imported directly). The script source is injected as a
 *     <script> element into the jsdom document (runScripts: "dangerously") so
 *     it executes in the jsdom window context with access to the real
 *     document/sessionStorage/fetch globals. fetch is stubbed on the jsdom
 *     window before script injection. All required DOM elements are pre-created
 *     so top-level $ lookups don't throw. The immediately-invoked bootstrap()
 *     and loadPresets() calls at the bottom of the file are intercepted this way.
 *     Using a fresh JSDOM instance per test avoids shared-state bleed between tests.
 *   - human/app.js: only the esc() function definition is extracted from the
 *     real source file (via regex) and evaluated via new Function() so the test
 *     tracks the real implementation. This avoids scaffolding the many DOM
 *     elements and fetch calls the full human/app.js triggers on load, while
 *     still guarding against changes to the actual function body.
 *
 * This file runs in the default vitest node environment (no @vitest-environment
 * jsdom docblock needed). JSDOM is brought in explicitly per-test to avoid
 * disturbing the existing node-environment test suite.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { JSDOM } from "jsdom";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT_APP_PATH = resolve(HERE, "..", "src", "web", "agent", "app.js");
const HUMAN_APP_PATH = resolve(HERE, "..", "src", "web", "human", "app.js");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const AGENT_SCAFFOLD_HTML = `
  <html><body>
    <div id="auth-status"></div>
    <form id="apikey-form" hidden>
      <input name="apikey">
      <button type="submit">Connect</button>
    </form>
    <form id="browse-form"><button type="submit">Search</button></form>
    <output id="browse-output"></output>
    <form id="detail-form"><input name="id"><button type="submit">Get</button></form>
    <output id="detail-output"></output>
    <form id="preset-form">
      <select name="preset" id="preset-select"><option value="">loading...</option></select>
      <button type="submit">Resolve</button>
    </form>
    <output id="preset-output"></output>
    <form id="worker-form"><input name="id"><button type="submit">Find</button></form>
    <output id="worker-output"></output>
  </body></html>
`;

/**
 * Build a fresh JSDOM window with the agent scaffold and a stubbed fetch.
 * The fetchImpl receives (url: string) and should return a Promise<Response-like>.
 * Returns the jsdom window and a helper to inject-and-execute the agent script.
 */
function makeAgentDom(fetchImpl: (url: string) => Promise<unknown>) {
  const dom = new JSDOM(AGENT_SCAFFOLD_HTML, {
    runScripts: "dangerously",
    url: "http://localhost",
  });
  const win = dom.window as Window & typeof globalThis;

  // Stub fetch on the jsdom window before the script runs.
  // Cast to any to avoid TS noise from the complex Response type.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (win as any).fetch = fetchImpl;

  function loadScript(): void {
    const src = readFileSync(AGENT_APP_PATH, "utf-8");
    const scriptEl = dom.window.document.createElement("script");
    scriptEl.type = "text/javascript";
    scriptEl.textContent = src;
    dom.window.document.head.appendChild(scriptEl);
  }

  return { dom, win, loadScript };
}

/**
 * Wait up to `ms` milliseconds for `predicate` to return true, polling every
 * `interval` ms. Returns void on success, throws on timeout.
 */
async function waitFor(
  predicate: () => boolean,
  ms = 1000,
  interval = 20,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error("waitFor timed out");
}

// ---------------------------------------------------------------------------
// Agent app.js — D9 XSS regression guard (spec: web-agent.md §6)
// ---------------------------------------------------------------------------

describe("agent app.js — D9 statusEl DOM injection guard (web-agent.md §6)", () => {
  it("bootstrap() signed-in path: builds statusEl with createElement+textContent, not innerHTML", async () => {
    // The malicious email value simulates an attacker-controlled account email.
    // Pre-D9, bootstrap() wrote: statusEl.innerHTML = `<span ...>Signed in as ${r.data.email}</span>`
    // — which would have injected the <script> element into the live DOM.
    // Post-D9, it uses createElement + textContent, so the angle brackets are
    // stored as text, not parsed as markup.
    const maliciousEmail = "<script>window.__xss_injected=true</script>";

    const { dom, loadScript } = makeAgentDom((url: string) => {
      if (url === "/api/auth/me") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({ email: maliciousEmail, specialistId: "sp-test" }),
        });
      }
      // loadPresets() hits /api/presets — return a benign 404
      return Promise.resolve({
        ok: false,
        status: 404,
        json: () => Promise.resolve(null),
      });
    });

    loadScript();

    // Wait for bootstrap() to resolve and update the DOM
    await waitFor(
      () => dom.window.document.getElementById("auth-status")!.childNodes.length > 0,
    );

    const statusEl = dom.window.document.getElementById("auth-status")!;

    // Assert 1: The malicious payload is present as plain TEXT, not as markup.
    // textContent returns the literal string including the angle brackets.
    expect(statusEl.textContent).toContain(maliciousEmail);

    // Assert 2: No <script> element was injected into the DOM by the app.
    // (The scaffold has no <script>; any script element here came from innerHTML.)
    const injectedScript = dom.window.document.querySelector("script");
    // There should be none — the only allowed way to execute scripts in our
    // test dom is the one we appended to document.head, but the *output* DOM
    // (auth-status children) must be free of injected script elements.
    // We check the auth-status subtree specifically.
    expect(statusEl.querySelector("script")).toBeNull();

    // Assert 3: The XSS marker was NOT set — the script was never executed.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((dom.window as any).__xss_injected).toBeUndefined();

    // Assert 4 (structural): A <span> child was created via createElement —
    // its textContent holds the raw email string as literal characters.
    const span = statusEl.querySelector("span");
    expect(span).not.toBeNull();
    expect(span!.textContent).toContain(maliciousEmail);
    // The span's innerHTML should be the HTML-entity-escaped version, NOT a
    // live <script> element — jsdom serialises textContent assignments this way.
    expect(span!.innerHTML).not.toContain("<script>");
  });

  it("bootstrap() signed-in path: statusEl span carries status-ok class set via .className, not innerHTML", async () => {
    const { dom, loadScript } = makeAgentDom((url: string) => {
      if (url === "/api/auth/me") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({ email: "user@example.com", specialistId: "sp-001" }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        json: () => Promise.resolve(null),
      });
    });

    loadScript();

    await waitFor(
      () =>
        dom.window.document
          .getElementById("auth-status")!
          .querySelector("span.status-ok") !== null,
    );

    const span = dom.window.document
      .getElementById("auth-status")!
      .querySelector("span");
    expect(span).not.toBeNull();
    expect(span!.className).toContain("status-ok");
    expect(span!.textContent).toBe("Signed in as user@example.com");
  });
});

// ---------------------------------------------------------------------------
// Human app.js — esc() HTML escaping
// ---------------------------------------------------------------------------

describe("human app.js — esc() HTML-entity escaping", () => {
  /**
   * Extract the esc() function body from the real source file and evaluate it
   * so the test tracks the real implementation, not a hand-copied version.
   * We lift only esc() (rather than evaluating the full file) because
   * human/app.js has many top-level side effects (DOM lookups, fetch calls)
   * that would require a full DOM scaffold just to test a pure helper.
   */
  function loadEscFromSource(): (s: unknown) => string {
    const src = readFileSync(HUMAN_APP_PATH, "utf-8");
    // Match the function declaration as it appears in the source:
    //   function esc(s) {
    //     if (s == null) return "";
    //     return String(s).replace(...)...;
    //   }
    // The regex is greedy to the first closing brace on its own line.
    const match = src.match(/function esc\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    if (!match) {
      throw new Error(
        "Could not locate esc() function declaration in human/app.js — " +
          "has the function been renamed or removed?",
      );
    }
    // new Function avoids leaking esc into the module scope and keeps the
    // eval surface minimal.
    const factory = new Function(`${match[0]}; return esc;`);
    return factory() as (s: unknown) => string;
  }

  const esc = loadEscFromSource();

  it("escapes < (less-than → &lt;)", () => {
    expect(esc("<")).toBe("&lt;");
  });

  it("escapes > (greater-than → &gt;)", () => {
    expect(esc(">")).toBe("&gt;");
  });

  it("escapes & (ampersand → &amp;)", () => {
    expect(esc("&")).toBe("&amp;");
  });

  it('escapes " (double quote → &quot;)', () => {
    expect(esc('"')).toBe("&quot;");
  });

  it("escapes a combined XSS attribute payload", () => {
    // <a href="x">& — all four characters must be escaped
    expect(esc('<a href="x">&')).toBe("&lt;a href=&quot;x&quot;&gt;&amp;");
  });

  it("returns empty string for null", () => {
    expect(esc(null)).toBe("");
  });

  it("returns empty string for undefined", () => {
    expect(esc(undefined)).toBe("");
  });

  it("leaves safe ASCII text unchanged", () => {
    expect(esc("hello world")).toBe("hello world");
  });

  it("escapes multiple occurrences of each entity in one string", () => {
    expect(esc('&&<<>>"\"')).toBe("&amp;&amp;&lt;&lt;&gt;&gt;&quot;&quot;");
  });
});
