import type { Assessment } from "./types.js";

const MS_PER_HOUR = 3_600_000;

export function hoursBetween(earlier: Date, later: Date): number {
  return (later.getTime() - earlier.getTime()) / MS_PER_HOUR;
}

export function decay(
  rawConfidence: number,
  halflifeHours: number | null,
  hoursElapsed: number,
): number {
  if (halflifeHours === null || halflifeHours <= 0) return rawConfidence;
  if (hoursElapsed <= 0) return rawConfidence;
  return rawConfidence * Math.pow(0.5, hoursElapsed / halflifeHours);
}

export interface PickInput {
  assessments: Assessment[];
  halflifeHours: number | null;
  threshold: number;
  now: Date;
}

export interface PickOutput {
  assessment: Assessment;
  decayedConfidence: number;
}

export function pickValue(input: PickInput): PickOutput | null {
  const sorted = [...input.assessments].sort(
    (a, b) => b.assessedAt.getTime() - a.assessedAt.getTime(),
  );
  for (const a of sorted) {
    if (a.isOutlier) continue;
    const c = decay(
      a.confidence,
      input.halflifeHours,
      hoursBetween(a.assessedAt, input.now),
    );
    if (c >= input.threshold) {
      return { assessment: a, decayedConfidence: c };
    }
  }
  return null;
}
