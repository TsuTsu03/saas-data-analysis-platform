/** Middle value of an array already sorted ascending. */
export function medianOfSorted(sorted: ArrayLike<number>): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export const median = (values: ArrayLike<number>) => medianOfSorted(Float64Array.from(values).sort());

/** Median absolute deviation: the median distance from the median. One extreme value cannot move it far. */
export function mad(values: ArrayLike<number>, center = median(values)): number {
  return median(Float64Array.from(values, (v) => Math.abs(v - center)));
}

/** Cut-off for the modified z-score 0.6745 * |x - median| / MAD, from Iglewicz and Hoaglin (1993). */
export const MAX_Z = 3.5;

/** The range outside which a value is an outlier, or null when over half the values are equal. */
export function usualRange(sorted: ArrayLike<number>): { low: number; high: number } | null {
  if (sorted.length < 20) return null;
  const center = medianOfSorted(sorted);
  const reach = (MAX_Z * mad(sorted, center)) / 0.6745;
  // Six digits are enough for a cut-off, and it stays readable in the query that uses it.
  const round = (x: number) => Number(x.toPrecision(6));
  return reach > 0 ? { low: round(center - reach), high: round(center + reach) } : null;
}
