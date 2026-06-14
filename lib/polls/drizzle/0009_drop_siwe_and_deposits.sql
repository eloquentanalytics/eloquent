-- x402 / SIWE tables moved to account service; drop dead schema from polls DB.
DROP TABLE IF EXISTS "processed_deposits";
--> statement-breakpoint
DROP TABLE IF EXISTS "siwe_nonces";