import type { Hono } from "hono";
import Stripe from "stripe";
import postgres from "postgres";
import { createAccountApp } from "./app.js";
import { ensureSchema } from "./schema.js";

export interface ServiceModule {
  name: "account";
  createApp(env: NodeJS.ProcessEnv): Promise<Hono>;
}

const service: ServiceModule = {
  name: "account" as const,

  async createApp(env: NodeJS.ProcessEnv): Promise<Hono> {
    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) throw new Error("Missing DATABASE_URL");

    const stripeSecretKey = env.STRIPE_SECRET_KEY;
    if (!stripeSecretKey) throw new Error("Missing STRIPE_SECRET_KEY");

    const stripeWebhookSecret = env.STRIPE_WEBHOOK_SECRET;
    if (!stripeWebhookSecret) throw new Error("Missing STRIPE_WEBHOOK_SECRET");

    const sql = postgres(databaseUrl);
    const stripe = new Stripe(stripeSecretKey, {
      apiVersion: "2025-02-24.acacia" as Stripe.LatestApiVersion,
    });

    // Ensure account schema tables exist
    await ensureSchema(sql);

    return createAccountApp({
      db: sql,
      stripe,
      stripePriceId: env.STRIPE_PRICE_ID ?? "",
      stripeMeterId: env.STRIPE_METER_ID ?? "",
      stripeWebhookSecret,
      serviceFeeRate: parseFloat(env.SERVICE_FEE_RATE ?? "0.10"),
    });
  },
};

export default service;
