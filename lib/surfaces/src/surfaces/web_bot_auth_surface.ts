/**
 * web_bot_auth_surface — Bot request signature verification framework
 * for authenticated crawler access.
 *
 * Agents sign requests with X-Bot-Signature, X-Bot-KeyId, and
 * X-Request-Timestamp so the server can verify their identity without
 * relying on spoofable User-Agent headers.
 *
 * References:
 *   - Web Bot Authentication (Experimental)
 *
 * Artifacts:
 *   GET /api/bot-auth/verify  — Diagnostic endpoint for bot signature testing
 */

import type { SurfaceRegistration } from "../types.js";

export const webBotAuthSurface: SurfaceRegistration = {
  metadata: {
    pattern_id: "web_bot_auth_surface",
    category: "speculative",
    user_types: ["coding_agent", "browser_agent"],
    description: "Bot request signature verification framework for authenticated crawler access",
    user_story:
      "As a verified web crawler or AI bot, I sign my requests with cryptographic signatures so the server can verify my identity without relying on spoofable User-Agent headers, because request signing prevents bot impersonation and enables authenticated access control.",
    artifacts: ["Middleware: Bot signature verification", "Response header: X-Bot-Verified", "GET /api/bot-auth/verify"],
    detection_rule: "Presence of X-Bot-Signature or similar authentication headers in requests",
    standard_refs: ["Web Bot Authentication (Experimental)"],
  },
  mount(router) {
    // Middleware to detect and verify bot signatures
    router.use("*", async (ctx, next) => {
      // Check for bot signature headers (various schemes)
      const botSignature = ctx.header("X-Bot-Signature");
      const botKeyId = ctx.header("X-Bot-KeyId");
      const timestamp = ctx.header("X-Request-Timestamp");

      let isVerifiedBot = false;
      const botIdentity: string | null = null;

      // Basic signature verification framework
      // In production, this would verify signatures against known bot public keys
      if (botSignature && botKeyId && timestamp) {
        // Placeholder for signature verification
        // Real implementation would:
        // 1. Fetch bot's public key from registry
        // 2. Verify signature = sign(method + path + timestamp + body, private_key)
        // 3. Check timestamp is within acceptable window (e.g., 5 minutes)
        // 4. Verify key ID matches registered bot

        // For now, we just log that we detected a signature attempt
        console.debug("[BotAuth] Detected signed bot request", {
          keyId: botKeyId,
          timestamp,
          path: ctx.path,
        });

        // In a real implementation, after successful verification:
        // isVerifiedBot = true;
        // botIdentity = botKeyId;
      }

      // Google Verified Bot token check
      const googleBotToken = ctx.header("X-Crawler-Verification");
      if (googleBotToken) {
        // Google's verification would involve:
        // 1. Reverse DNS lookup of IP
        // 2. Forward DNS lookup to verify
        // 3. Token validation
        console.debug("[BotAuth] Detected Google Verified Bot token");
      }

      await next();

      // Add verification status to response headers (for debugging)
      if (isVerifiedBot) {
        ctx.setHeader("X-Bot-Verified", "true");
        ctx.setHeader("X-Bot-Identity", botIdentity || "unknown");
      }
    });

    // Diagnostic endpoint for bot signature testing
    router.get("/api/bot-auth/verify", (ctx) => {
      // In production, this would be true if signature verification succeeded
      const isVerified = false;

      return ctx.json({
        verified: isVerified,
        identity: null,
        headers_received: {
          signature: ctx.header("X-Bot-Signature") ? "present" : "missing",
          keyId: ctx.header("X-Bot-KeyId") ? "present" : "missing",
          timestamp: ctx.header("X-Request-Timestamp") ? "present" : "missing",
          google_token: ctx.header("X-Crawler-Verification") ? "present" : "missing",
        },
        message: isVerified
          ? "Bot identity verified via cryptographic signature"
          : "No valid bot signature detected. To authenticate as a verified bot, include X-Bot-Signature, X-Bot-KeyId, and X-Request-Timestamp headers.",
      });
    });
  },
};
