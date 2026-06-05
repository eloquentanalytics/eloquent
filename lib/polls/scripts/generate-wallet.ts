/**
 * Generate a production USDC wallet for x402 payments.
 * Run: npx tsx scripts/generate-wallet.ts
 */
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { writeFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const privateKey = generatePrivateKey();
const account = privateKeyToAccount(privateKey);

const output = `# Production USDC Wallet (Base mainnet)
# Generated: ${new Date().toISOString()}
# Set X402_PAY_TO_ADDRESS in /opt/eloquent/.env on the Droplet to the address below.
# Store the private key securely — it controls fund withdrawals.

Address: ${account.address}
Private Key: ${privateKey}
`;

const outputPath = resolve(__dirname, "../dev/production-wallet.txt");
writeFileSync(outputPath, output, "utf-8");

console.log("Production wallet generated:");
console.log(`  Address:     ${account.address}`);
console.log(`  Private Key: ${privateKey}`);
console.log(`  Written to:  ${outputPath}`);
