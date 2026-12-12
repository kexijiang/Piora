// A deterministic, bounded Bernoulli experiment. No ambient randomness or 3rd-party code.
export function experiment(percent: number, trials: number, seed: number) {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100 ||
      !Number.isInteger(trials) || trials < 1 || trials > 50_000 ||
      !Number.isInteger(seed) || seed < 0 || seed > 1_000_000_000) return null;
  let state = seed;
  let hits = 0;
  for (let i = 0; i < trials; i++) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    if (state / 4294967296 < percent / 100) hits++;
  }
  return { hits, rate: hits * 100 / trials, expected: percent * trials / 100 };
}
