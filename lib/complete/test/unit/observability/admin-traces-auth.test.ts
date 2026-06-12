import { describe, it, expect } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerAdminRoutes } from "../../../src/observability/routes.js";
import { TraceBuffer } from "../../../src/observability/buffer.js";

/**
 * §11.2 of lib/complete/spec/SPEC.md — `/v1/admin/traces` and
 * `/v1/admin/traces/{correlationId}` are master-key gated. Any non-master
 * issued key, and any unauthenticated request, must be rejected with the
 * complete OpenAI error envelope (§4.5 errorBody shape):
 *
 *   { error: { message: "Unauthorized",
 *              type:    "authentication_error",
 *              param:   null,
 *              code:    null } }
 *
 * The shared auth middleware resolves the master `ELOQUENT_API_KEY` path
 * to `getAuth(c)?.isMaster === true`; any issued `eqk-…` key resolves
 * to `false`; an unauthenticated request resolves to `null`. The handler
 * gate treats anything other than a hard `true` as 401, mirroring the
 * `/v1/admin/jobs` master gate in `jobs-routes.ts`.
 */

type AuthState =
  | { kind: "master" }
  | { kind: "issued"; specialistId: string }
  | { kind: "none" };

function createApp(auth: AuthState, buffer: TraceBuffer): OpenAPIHono {
  const app = new OpenAPIHono();
  app.use(async (c, next) => {
    const setter = c as unknown as { set(k: string, v: unknown): void };
    if (auth.kind === "master") {
      setter.set("eqAuth", {
        specialistId: null,
        email: null,
        isMaster: true,
        isOwner: true,
        method: "master",
      });
    } else if (auth.kind === "issued") {
      setter.set("eqAuth", {
        specialistId: auth.specialistId,
        email: null,
        isMaster: false,
        isOwner: false,
        method: "bearer",
      });
    }
    // kind === "none" leaves eqAuth unset.
    await next();
  });
  registerAdminRoutes(app, { traceBuffer: buffer });
  return app;
}

describe("GET /v1/admin/traces — master-key gated (§11.2)", () => {
  it("returns 401 with no auth context", async () => {
    const buffer = new TraceBuffer();
    const app = createApp({ kind: "none" }, buffer);

    const res = await app.request("/v1/admin/traces");
    expect(res.status).toBe(401);
    const body = (await res.json()) as {
      error: { message: string; type: string; param: string | null; code: string | null };
    };
    expect(body.error.type).toBe("authentication_error");
    expect(body.error.param).toBeNull();
    expect(body.error.code).toBeNull();
  });

  it("returns 401 with a non-master issued key", async () => {
    const buffer = new TraceBuffer();
    const app = createApp(
      { kind: "issued", specialistId: "00000000-0000-0000-0000-000000000001" },
      buffer,
    );

    const res = await app.request("/v1/admin/traces");
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { type: string } };
    expect(body.error.type).toBe("authentication_error");
  });

  it("returns 200 with an empty traces array when the master key is present and no traces are buffered", async () => {
    const buffer = new TraceBuffer();
    const app = createApp({ kind: "master" }, buffer);

    const res = await app.request("/v1/admin/traces");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      traces: unknown[];
      count: number;
    };
    expect(body.traces).toEqual([]);
    expect(body.count).toBe(0);
  });
});

describe("GET /v1/admin/traces/{correlationId} — master-key gated (§11.2)", () => {
  it("returns 401 with no auth context", async () => {
    const buffer = new TraceBuffer();
    const app = createApp({ kind: "none" }, buffer);

    const res = await app.request("/v1/admin/traces/some-cid");
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { type: string } };
    expect(body.error.type).toBe("authentication_error");
  });

  it("returns 401 with a non-master issued key", async () => {
    const buffer = new TraceBuffer();
    const app = createApp(
      { kind: "issued", specialistId: "00000000-0000-0000-0000-000000000001" },
      buffer,
    );

    const res = await app.request("/v1/admin/traces/some-cid");
    expect(res.status).toBe(401);
  });

  it("returns 404 with the master key when no trace is found (auth passes the gate)", async () => {
    const buffer = new TraceBuffer();
    const app = createApp({ kind: "master" }, buffer);

    const res = await app.request("/v1/admin/traces/nonexistent");
    expect(res.status).toBe(404);
  });
});
