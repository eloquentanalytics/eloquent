import { spawn, type ChildProcess } from "node:child_process";
import { log } from "./utils.js";

let serverProcess: ChildProcess | null = null;

export async function startDevServer(
  port: number,
  cwd: string
): Promise<void> {
  log("server", `Starting dev server on port ${port}...`);

  serverProcess = spawn("npx", ["tsx", "src/index.ts"], {
    cwd,
    env: {
      ...process.env,
      PORT: String(port),
      E2E_TEST_MODE: "true",
      NODE_ENV: "development",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  serverProcess.stdout?.on("data", (data: Buffer) => {
    const line = data.toString().trim();
    if (line) log("server:out", line);
  });

  serverProcess.stderr?.on("data", (data: Buffer) => {
    const line = data.toString().trim();
    if (line) log("server:err", line);
  });

  serverProcess.on("exit", (code) => {
    log("server", `Dev server exited with code ${code}`);
    serverProcess = null;
  });

  await waitForHealth(port);
  log("server", `Dev server healthy on port ${port}`);
}

async function waitForHealth(
  port: number,
  maxWaitMs = 30_000,
  intervalMs = 500
): Promise<void> {
  const start = Date.now();
  const url = `http://localhost:${port}/api/health`;

  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const body = await res.json();
        if (body.status === "ok") return;
      }
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  throw new Error(
    `Dev server did not become healthy within ${maxWaitMs / 1000}s`
  );
}

export function killDevServer(): void {
  if (serverProcess) {
    log("server", "Killing dev server...");
    serverProcess.kill("SIGTERM");
    serverProcess = null;
  }
}
