import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
import pg from "pg";
import Stripe from "stripe";
import {
  S3Client,
  HeadBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function env(key: string): string {
  return process.env[key]?.trim() ?? "";
}

function mask(value: string, visible = 6): string {
  if (value.length <= visible) return value;
  return value.slice(0, visible) + "...";
}

const results: { label: string; pass: boolean; detail: string }[] = [];

function pass(label: string, detail: string) {
  results.push({ label, pass: true, detail });
  console.log(`[PASS] ${label} — ${detail}`);
}

function fail(label: string, detail: string) {
  results.push({ label, pass: false, detail });
  console.log(`[FAIL] ${label} — ${detail}`);
}

// ---------------------------------------------------------------------------
// 1. Postgres
// ---------------------------------------------------------------------------

async function checkPostgres() {
  const url = env("DATABASE_URL");
  if (!url) return fail("Postgres", "DATABASE_URL is empty");

  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
    const res = await client.query("SELECT current_database() AS db");
    const dbName = res.rows[0].db;
    pass("Postgres", `connected to ${dbName}`);
  } catch (err: any) {
    fail("Postgres", err.message ?? String(err));
  } finally {
    await client.end().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// 2. Auth0
// ---------------------------------------------------------------------------

async function checkAuth0() {
  const domain = env("AUTH0_DOMAIN");
  const clientId = env("AUTH0_CLIENT_ID");
  const clientSecret = env("AUTH0_CLIENT_SECRET");

  if (!domain || !clientId || !clientSecret) {
    return fail("Auth0", "AUTH0_DOMAIN, AUTH0_CLIENT_ID, or AUTH0_CLIENT_SECRET is empty");
  }

  try {
    // Verify domain is reachable
    const oidcRes = await fetch(`https://${domain}/.well-known/openid-configuration`);
    if (!oidcRes.ok) {
      return fail("Auth0", `domain unreachable — ${oidcRes.status} ${oidcRes.statusText}`);
    }

    // Verify client_id + client_secret via client_credentials grant
    // A 403 "access_denied" means credentials are valid but no API audience is configured — that's fine.
    // A 401 means bad credentials.
    const tokenRes = await fetch(`https://${domain}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret,
        audience: `https://${domain}/api/v2/`,
      }),
    });

    if (tokenRes.status === 401) {
      const body = await tokenRes.text();
      return fail("Auth0", `401 Unauthorized — client_id or client_secret is wrong (${body})`);
    }

    // 200 or 403 both mean credentials are valid
    pass("Auth0", `domain reachable, client ${mask(clientId)} authenticated`);
  } catch (err: any) {
    fail("Auth0", err.message ?? String(err));
  }
}

// ---------------------------------------------------------------------------
// 3. LiteLLM
// ---------------------------------------------------------------------------

async function checkLiteLLM() {
  const baseUrl = env("LITELLM_BASE_URL");
  const apiKey = env("LITELLM_API_KEY");

  if (!baseUrl || !apiKey) {
    return fail("LiteLLM", "LITELLM_BASE_URL or LITELLM_API_KEY is empty");
  }

  try {
    const start = Date.now();
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "Say OK" }],
        max_tokens: 3,
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      return fail("LiteLLM", `${res.status} ${res.statusText} — ${body.slice(0, 200)}`);
    }

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    pass("LiteLLM", `inference OK (openai/gpt-4o-mini responded in ${elapsed}s)`);
  } catch (err: any) {
    fail("LiteLLM", err.message ?? String(err));
  }
}

// ---------------------------------------------------------------------------
// 4. Stripe
// ---------------------------------------------------------------------------

async function checkStripe() {
  const secretKey = env("STRIPE_SECRET_KEY");
  const meterId = env("STRIPE_METER_ID");
  const priceId = env("STRIPE_PRICE_ID");

  if (!secretKey) return fail("Stripe", "STRIPE_SECRET_KEY is empty");

  try {
    const stripe = new Stripe(secretKey);

    // Verify the API key by retrieving the account
    const account = await stripe.accounts.retrieve();
    const acctId = account.id;

    // Check meter exists and is active
    if (meterId) {
      const meter = await stripe.billing.meters.retrieve(meterId);
      if (meter.status !== "active") {
        return fail("Stripe", `account ${acctId}, but meter ${meterId} status is "${meter.status}"`);
      }
    }

    // Check price exists
    if (priceId) {
      await stripe.prices.retrieve(priceId);
    }

    const parts = [`account ${acctId}`];
    if (meterId) parts.push("meter active");
    if (priceId) parts.push("price exists");
    pass("Stripe", parts.join(", "));
  } catch (err: any) {
    fail("Stripe", err.message ?? String(err));
  }
}

// ---------------------------------------------------------------------------
// 5. Cloudflare R2
// ---------------------------------------------------------------------------

async function checkR2() {
  const accountId = env("R2_ACCOUNT_ID");
  const bucket = env("R2_BUCKET_NAME");
  const accessKeyId = env("R2_ACCESS_KEY_ID");
  const secretAccessKey = env("R2_SECRET_ACCESS_KEY");

  if (!accountId || !bucket || !accessKeyId || !secretAccessKey) {
    return fail("R2", "R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ACCESS_KEY_ID, or R2_SECRET_ACCESS_KEY is empty");
  }

  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });

  const testKey = `_credential-check-${Date.now()}.txt`;

  try {
    // Verify bucket exists
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));

    // Write
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: testKey,
        Body: "credential check",
        ContentType: "text/plain",
      })
    );

    // Read
    await s3.send(new GetObjectCommand({ Bucket: bucket, Key: testKey }));

    // Cleanup
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: testKey }));

    pass("R2", `bucket ${bucket}, read/write OK`);
  } catch (err: any) {
    fail("R2", err.message ?? String(err));
  }
}

// ---------------------------------------------------------------------------
// 6. Env completeness
// ---------------------------------------------------------------------------

function checkEnv() {
  const required = [
    "DATABASE_URL",
    "APP_BASE_URL",
    "AUTH0_DOMAIN",
    "AUTH0_ISSUER_BASE_URL",
    "AUTH0_CLIENT_ID",
    "AUTH0_CLIENT_SECRET",
    "AUTH0_SECRET",
    "LITELLM_BASE_URL",
    "LITELLM_API_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
    "STRIPE_METER_ID",
    "STRIPE_PRICE_ID",
    "SERVICE_FEE_RATE",
    "R2_ACCOUNT_ID",
    "R2_BUCKET_NAME",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
  ];

  const missing = required.filter((k) => !env(k));

  if (missing.length > 0) {
    fail("Env", `missing: ${missing.join(", ")}`);
  } else {
    pass("Env", `all ${required.length} required variables present`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  console.log("");

  await checkPostgres();
  await checkAuth0();
  await checkLiteLLM();
  await checkStripe();
  await checkR2();
  checkEnv();

  console.log("");
  const passed = results.filter((r) => r.pass).length;
  console.log(`${passed}/${results.length} checks passed`);

  if (passed < results.length) {
    process.exit(1);
  }
}

main();
