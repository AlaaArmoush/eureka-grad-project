const NICE_STEPS = [1, 2, 5, 10];

// The smallest 1, 2 or 5 × 10ⁿ that is at least value, for the graphs' axes.
export function niceCeiling(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  return (NICE_STEPS.find((step) => step * power >= value * (1 - 1e-9)) ?? 10) * power;
}
