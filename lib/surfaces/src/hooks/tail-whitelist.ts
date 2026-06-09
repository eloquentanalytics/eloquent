/**
 * Auto-whitelist login hook for the tail service (tail SPEC §5.2).
 *
 * Called from every service's Auth0 callback after a successful login.
 * If the authenticated user is the platform owner (matched by email or
 * TAIL_OWNER_SUBJECT), POSTs the caller's IP to the tail service's
 * internal /api/whitelist/auto endpoint with a 24-hour expiry.
 *
 * Self-sufficient: reads TAIL_API_KEY and TAIL_BASE_URL from process.env
 * when not provided in config, so consuming services don't need to wire
 * tail-specific env vars through their app/service layers.
 *
 * Fire-and-forget — failures are logged but never block the login flow.
 */

/** Hardcoded platform owner email. */
const OWNER_EMAIL = "philip@eloquentanalytics.com";

export interface TailAutoWhitelistConfig {
  /** Auth0 subject ID of the platform owner. Secondary to email match. */
  ownerSubject?: string;
  /** Internal URL of the tail service (e.g. "http://tail:3000"). Falls back to process.env.TAIL_BASE_URL, then "http://tail:3000". */
  tailBaseUrl?: string;
  /** Master API key accepted by the tail service. Falls back to process.env.TAIL_API_KEY. */
  tailApiKey?: string;
}

/**
 * Fire-and-forget: if the logged-in user is the platform owner,
 * whitelist their current IP on the tail service for 24 hours.
 *
 * Safe to call on every login — the tail endpoint upserts, so repeated
 * calls just extend the expiry.
 */
export function autoWhitelistOwner(
  config: TailAutoWhitelistConfig,
  loginSubject: string,
  clientIp: string,
  loginEmail?: string,
): void {
  // Match by email first (primary), then by ownerSubject (secondary/compat)
  const isOwner =
    (loginEmail != null && loginEmail === OWNER_EMAIL) ||
    (config.ownerSubject != null && loginSubject === config.ownerSubject);
  if (!isOwner) return;

  // Resolve tail connection from config, falling back to process.env
  const tailBaseUrl =
    config.tailBaseUrl ||
    process.env.TAIL_BASE_URL ||
    "http://tail:3000";
  const tailApiKey =
    config.tailApiKey ||
    process.env.TAIL_API_KEY;

  if (!tailApiKey) return;

  fetch(`${tailBaseUrl}/api/whitelist/auto`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tailApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ip: clientIp,
      owner_subject: loginSubject,
      expires_in: "24h",
    }),
  }).catch(() => {
    // Swallow — tail might not be running yet, or network may hiccup.
    // The owner can always re-login to refresh their whitelist entry.
  });
}
