import { pgTable, uuid, text, timestamp, jsonb, numeric, integer, boolean, unique } from "drizzle-orm/pg-core";

// Shared users table
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  auth0UserId: text("auth0_user_id").unique().notNull(),
  email: text("email").notNull(),
  stripeCustomerId: text("stripe_customer_id").unique(),
  stripeSubscriptionId: text("stripe_subscription_id").unique(),
  walletAddress: text("wallet_address").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// Poll inputs
export const epInputs = pgTable("ep_inputs", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  prompt: text("prompt").notNull(),
  options: jsonb("options").notNull(),
  pollType: text("poll_type").notNull().default("fptp"),
  modelPreset: text("model_preset"),
  confidenceThreshold: numeric("confidence_threshold", { precision: 4, scale: 3 }),
  maxCostUsd: numeric("max_cost_usd", { precision: 10, scale: 2 }),
  surface: text("surface"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Webhook idempotency
export const processedEvents = pgTable("processed_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: text("event_id").unique().notNull(),
  eventType: text("event_type").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow().notNull(),
});

// API keys
export const apiKeys = pgTable("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  keyHash: text("key_hash").unique().notNull(),
  keyPrefix: text("key_prefix").notNull(),
  label: text("label").notNull().default("default"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// x402 deposit idempotency (prevents txHash replay)
export const processedDeposits = pgTable("processed_deposits", {
  id: uuid("id").primaryKey().defaultRandom(),
  txHash: text("tx_hash").unique().notNull(),
  depositId: text("deposit_id").notNull(),
  payerAddress: text("payer_address").notNull(),
  amountUsd: numeric("amount_usd", { precision: 10, scale: 2 }).notNull(),
  userId: uuid("user_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// SIWE nonces (database-backed for multi-instance safety)
export const siweNonces = pgTable("siwe_nonces", {
  nonce: text("nonce").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Poll results
export const epResults = pgTable("ep_results", {
  id: uuid("id").primaryKey().defaultRandom(),
  resultId: text("result_id").unique().notNull(),
  userId: uuid("user_id").notNull().references(() => users.id),
  inputId: uuid("input_id").notNull().references(() => epInputs.id),
  gateId: text("gate_id").notNull(),
  dialSessionId: text("dial_session_id"),
  status: text("status").notNull(),
  pollType: text("poll_type").notNull().default("fptp"),
  winningOption: text("winning_option"),
  isTie: boolean("is_tie").notNull().default(false),
  tally: jsonb("tally").notNull(),
  votes: jsonb("votes").notNull(),
  totalCostUsd: numeric("total_cost_usd", { precision: 10, scale: 6 }).notNull().default("0"),
  meterEventIdentifier: text("meter_event_identifier"),
  modelsRequested: integer("models_requested").notNull(),
  modelsSucceeded: integer("models_succeeded").notNull(),
  modelsFailed: integer("models_failed").notNull().default(0),
  modelsSkipped: integer("models_skipped").notNull().default(0),
  earlyTerminated: boolean("early_terminated").notNull().default(false),
  terminationReason: text("termination_reason"),
  confidenceThreshold: numeric("confidence_threshold", { precision: 4, scale: 3 }).default("0.950"),
  maxCostUsd: numeric("max_cost_usd", { precision: 10, scale: 2 }).default("1.00"),
  gatherMs: integer("gather_ms"),
  totalMs: integer("total_ms"),
  surface: text("surface"),
  visibility: text("visibility").notNull().default("private"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Async poll sessions (stateful lifecycle surface)
export const pollSessions = pgTable("poll_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  status: text("status").notNull().default("pending"),
  question: text("question").notNull(),
  options: jsonb("options").notNull(),
  pollType: text("poll_type").notNull().default("fptp"),
  preset: text("preset"),
  confidenceThreshold: numeric("confidence_threshold", { precision: 4, scale: 3 }),
  maxCostUsd: numeric("max_cost_usd", { precision: 10, scale: 2 }),
  surface: text("surface"),
  resultId: text("result_id"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// Poll feedback (feedback loop surface)
export const pollFeedback = pgTable("poll_feedback", {
  id: uuid("id").primaryKey().defaultRandom(),
  pollId: text("poll_id").notNull(),
  userId: uuid("user_id").references(() => users.id),
  outcomeCorrect: boolean("outcome_correct"),
  confidence: numeric("confidence", { precision: 3, scale: 2 }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Poll subscriptions (user ↔ result tracking)
export const pollSubscriptions = pgTable("poll_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  resultId: text("result_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  unique("poll_subscriptions_user_id_result_id_unique").on(table.userId, table.resultId),
]);
