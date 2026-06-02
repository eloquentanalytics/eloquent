#!/usr/bin/env node
/**
 * Pre-deploy script: applies database migrations idempotently.
 * Runs as CJS so it works without tsx in the Render build environment.
 *
 * Each migration checks whether it's already been applied before running.
 */

const { Client } = require("pg");
const fs = require("fs");
const path = require("path");

async function columnExists(client, table, column) {
  const res = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return res.rows.length > 0;
}

async function tableExists(client, table) {
  const res = await client.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = $1`,
    [table]
  );
  return res.rows.length > 0;
}

async function applyMigration(client, filename, description) {
  console.log(`Pre-deploy: Applying ${description}...`);
  const sql = fs.readFileSync(
    path.join(__dirname, "..", "drizzle", filename),
    "utf8"
  );
  await client.query(sql);
  console.log(`Pre-deploy: ${description} applied successfully.`);
}

async function main() {
  const client = new Client(process.env.DATABASE_URL);
  await client.connect();

  try {
    // Migration 0002: FPTP poll model
    // Check if old schema exists (has 'confidence' column) or new schema missing
    const hasOldConfidence = await columnExists(client, "ep_results", "confidence");
    const hasWinningOption = await columnExists(client, "ep_results", "winning_option");

    if (hasOldConfidence) {
      await applyMigration(client, "0002_poll_model_fptp.sql", "FPTP migration (0002)");
    } else if (!hasWinningOption) {
      await applyMigration(client, "0002_poll_model_fptp.sql", "FPTP migration (0002)");
    } else {
      console.log("Pre-deploy: Migration 0002 already applied.");
    }

    // Migration 0003: Early termination columns
    const hasEarlyTerminated = await columnExists(client, "ep_results", "early_terminated");

    if (!hasEarlyTerminated) {
      await applyMigration(client, "0003_poll_early_termination.sql", "Early termination migration (0003)");
    } else {
      console.log("Pre-deploy: Migration 0003 already applied.");
    }

    // Migration 0004: API keys
    const hasApiKeys = await tableExists(client, "api_keys");
    if (!hasApiKeys) {
      await applyMigration(client, "0004_moaning_husk.sql", "API keys table (0004)");
    } else {
      console.log("Pre-deploy: Migration 0004 already applied.");
    }

    // Migration 0005: users.wallet_address (SIWE / wallet identity)
    const hasWalletAddress = await columnExists(client, "users", "wallet_address");
    if (!hasWalletAddress) {
      await applyMigration(client, "0005_cultured_earthquake.sql", "Wallet address column (0005)");
    } else {
      console.log("Pre-deploy: Migration 0005 already applied.");
    }

    // Migration 0006: x402 processed deposits + SIWE nonces
    const hasProcessedDeposits = await tableExists(client, "processed_deposits");
    if (!hasProcessedDeposits) {
      await applyMigration(client, "0006_slow_tag.sql", "Processed deposits + SIWE nonces (0006)");
    } else {
      console.log("Pre-deploy: Migration 0006 already applied.");
    }

    // Migration 0007: poll_sessions, poll_feedback, ep_results.visibility, ep_inputs.surface, ep_results.surface
    const hasVisibility = await columnExists(client, "ep_results", "visibility");
    if (!hasVisibility) {
      await applyMigration(client, "0007_unique_warlock.sql", "Poll sessions + feedback + visibility (0007)");
    } else {
      console.log("Pre-deploy: Migration 0007 already applied.");
    }

    // Migration 0008: poll_subscriptions
    const hasPollSubscriptions = await tableExists(client, "poll_subscriptions");
    if (!hasPollSubscriptions) {
      await applyMigration(client, "0008_poll_subscriptions.sql", "Poll subscriptions (0008)");
    } else {
      console.log("Pre-deploy: Migration 0008 already applied.");
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Pre-deploy migration failed:", err.message);
  process.exit(1);
});
