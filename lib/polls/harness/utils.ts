import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function generateRunId(): string {
  const now = new Date();
  const date = now.toISOString().slice(0, 10); // YYYY-MM-DD
  const rand = Math.random().toString(36).slice(2, 8);
  return `run-${date}-${rand}`;
}

export function ensureArtifactsDir(artifactsDir: string): void {
  mkdirSync(artifactsDir, { recursive: true });
}

export function saveArtifact(
  artifactsDir: string,
  filename: string,
  content: string
): string {
  const filepath = join(artifactsDir, filename);
  writeFileSync(filepath, content, "utf-8");
  return filepath;
}

export function log(prefix: string, message: string): void {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] [${prefix}] ${message}`);
}

export function logCost(label: string, costUsd: number): void {
  log("cost", `${label}: $${costUsd.toFixed(4)}`);
}

export function formatDuration(ms: number): string {
  const secs = Math.floor(ms / 1000);
  const mins = Math.floor(secs / 60);
  const remainSecs = secs % 60;
  return mins > 0 ? `${mins}m ${remainSecs}s` : `${remainSecs}s`;
}
