const OUTLIER_SIGMA = 3;

export function detectNumericOutlier(
  value: string,
  priorValues: ReadonlyArray<string>,
): boolean {
  const v = Number.parseFloat(value);
  if (Number.isNaN(v)) return false;

  const nums: number[] = [];
  for (const p of priorValues) {
    const n = Number.parseFloat(p);
    if (!Number.isNaN(n)) nums.push(n);
  }
  if (nums.length < 2) return false;

  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const variance =
    nums.reduce((a, b) => a + (b - mean) * (b - mean), 0) / nums.length;
  const std = Math.sqrt(variance);

  if (std === 0) return v !== mean;
  return Math.abs(v - mean) > OUTLIER_SIGMA * std;
}
