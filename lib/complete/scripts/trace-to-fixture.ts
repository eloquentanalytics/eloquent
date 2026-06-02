#!/usr/bin/env npx tsx
/**
 * Convert an InteractionTrace JSON into a test fixture + test skeleton.
 *
 * Usage:
 *   npx tsx scripts/trace-to-fixture.ts ./traces/2026-05-03_abc123.json
 *   curl -s ... | npx tsx scripts/trace-to-fixture.ts -
 *   npx tsx scripts/trace-to-fixture.ts --url http://localhost:3000/v1/admin/traces/abc123
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";

interface InteractionTrace {
  correlationId: string;
  timestamp: string;
  model: string;
  originalRequest: unknown;
  capabilities?: unknown;
  transformedRequest?: unknown;
  upstreamResponse?: { status: number; body: unknown };
  error: { name: string; message: string; stack?: string };
  durationMs?: number;
}

async function readInput(): Promise<InteractionTrace> {
  const args = process.argv.slice(2);

  if (args.includes("--url")) {
    const urlIdx = args.indexOf("--url");
    const url = args[urlIdx + 1];
    if (!url) {
      console.error("--url requires a URL argument");
      process.exit(1);
    }
    const key = process.env.ELOQUENT_API_KEY ?? "";
    const res = await fetch(url, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
    });
    if (!res.ok) {
      console.error(`Failed to fetch trace: ${res.status} ${res.statusText}`);
      process.exit(1);
    }
    return (await res.json()) as InteractionTrace;
  }

  const source = args[0] ?? "-";
  let raw: string;

  if (source === "-") {
    // Read from stdin
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk as Buffer);
    }
    raw = Buffer.concat(chunks).toString("utf-8");
  } else {
    raw = await readFile(source, "utf-8");
  }

  return JSON.parse(raw) as InteractionTrace;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

function generateFixture(trace: InteractionTrace): string {
  const slug = slugify(trace.error.message);
  const upstreamBody = trace.upstreamResponse?.body;

  const lines = [
    `/**`,
    ` * Canned upstream response: ${trace.error.message}`,
    ` *`,
    ` * Captured from production failure trace.`,
    ` * Date: ${trace.timestamp}`,
    ` * Correlation ID: ${trace.correlationId}`,
    ` * Affected model: ${trace.model}`,
    ` * Error: ${trace.error.name}: ${trace.error.message}`,
    ` * Upstream status: ${trace.upstreamResponse?.status ?? "N/A"}`,
    ` */`,
    `export const ${toCamelCase(slug)} = ${JSON.stringify(upstreamBody ?? {}, null, 2)};`,
  ];

  return lines.join("\n") + "\n";
}

function generateTestSkeleton(trace: InteractionTrace): string {
  const slug = slugify(trace.error.message);
  const camel = toCamelCase(slug);

  return `
// --- Derived from trace ${trace.correlationId} (${trace.timestamp}) ---

describe("${trace.error.message}", () => {
  it("should handle ${trace.error.name} from ${trace.model}", async () => {
    // Import the fixture:
    // import { ${camel} } from "../fixtures/responses/native/${slug}.js";

    // TODO: Set up mock to return the fixture response
    // TODO: Call handleChatCompletion with the original request
    // TODO: Assert the expected behavior (error thrown, transformed response, etc.)

    // Original request model: ${trace.model}
    // Error: ${trace.error.name}: ${trace.error.message}
    // Upstream status: ${trace.upstreamResponse?.status ?? "N/A"}

    expect(true).toBe(false); // Remove after implementing
  });
});
`.trimStart();
}

function toCamelCase(slug: string): string {
  return slug.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

async function main() {
  const trace = await readInput();

  const slug = slugify(trace.error.message);
  const fixtureDir = join(
    dirname(new URL(import.meta.url).pathname),
    "..",
    "tests",
    "fixtures",
    "responses",
    "native",
  );
  const fixturePath = join(fixtureDir, `${slug}.ts`);

  await mkdir(fixtureDir, { recursive: true });

  const fixtureContent = generateFixture(trace);
  await writeFile(fixturePath, fixtureContent);
  console.error(`Fixture written: ${fixturePath}`);

  console.log("// --- Test skeleton (paste into production-edge-cases.test.ts) ---\n");
  console.log(generateTestSkeleton(trace));
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
