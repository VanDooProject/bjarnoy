// Plain statistics helpers. No state, no I/O.

/** Linear-interpolated percentile of an ascending-sorted array (p in 0..100). NaN for an empty array. */
export function percentileSorted(sorted, p) {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

export function sortedCopy(values) {
  return Float64Array.from(values).sort();
}

export function mean(values) {
  if (values.length === 0) return NaN;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

export function max(values) {
  let m = NaN;
  for (const v of values) if (!(v <= m)) m = v;
  return m;
}

export function median(values) {
  return percentileSorted(sortedCopy(values), 50);
}

/** Median absolute deviation (unscaled), like perfSweep.ts's sampleFrames. */
export function mad(values) {
  if (values.length === 0) return NaN;
  const m = median(values);
  return median(values.map((v) => Math.abs(v - m)));
}

/** count / mean / p50 / p90 / p95 / p99 / max of a list of numbers. */
export function distribution(values) {
  const sorted = sortedCopy(values);
  return {
    count: sorted.length,
    mean: mean(sorted),
    p50: percentileSorted(sorted, 50),
    p90: percentileSorted(sorted, 90),
    p95: percentileSorted(sorted, 95),
    p99: percentileSorted(sorted, 99),
    max: sorted.length ? sorted[sorted.length - 1] : NaN,
  };
}

export function countBy(items, keyFn) {
  const out = {};
  for (const item of items) {
    const key = keyFn(item);
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}
