import type { Query, QueryResult } from "./query";
import { mad, MAX_Z, median } from "./stats";
import { DAY } from "./values";

export const ANOMALY_METHOD =
  "Each point is compared with the median of the same position in the four cycles before and after it (the same weekday when grouped by day). " +
  "It is marked when the gap is more than 3.5 robust standard deviations, measured with the median absolute deviation of all gaps, and at least a quarter of the expected value.";

export type Anomaly = { index: number; score: number };

/**
 * `cycle` is 7 for daily data, so a Friday is compared with other Fridays, and 1 for weeks and months.
 * A null is a period with no value: it is neither judged nor compared with.
 */
export function findAnomalies(values: (number | null)[], cycle: number): Anomaly[] {
  const points: { index: number; gap: number; expected: number }[] = [];
  for (const [index, value] of values.entries()) {
    const near = [-4, -3, -2, -1, 1, 2, 3, 4].flatMap((k) => values[index + k * cycle] ?? []);
    if (value === null || near.length < 4) continue;
    const expected = median(near);
    points.push({ index, gap: value - expected, expected });
  }
  if (points.length < 12) return [];
  const gaps = points.map((p) => p.gap);
  // When most gaps are exactly zero the MAD is zero too, so use the mean absolute deviation instead.
  const spread = mad(gaps, 0) / 0.6745 || (gaps.reduce((sum, g) => sum + Math.abs(g), 0) / gaps.length) * 1.2533;
  if (spread === 0) return [];
  return points
    .filter(({ gap, expected }) => Math.abs(gap) > MAX_Z * spread && Math.abs(gap) >= Math.abs(expected) / 4)
    .map(({ index, gap }) => ({ index, score: gap / spread }))
    .sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
}

/** Days, weeks or months that stand out in the first measure of a result grouped by date, most extreme first. */
export function anomaliesByDate({ groupBy, measures }: Query, { rows, total }: QueryResult): { key: number; score: number }[] {
  if (!groupBy?.bucket || rows.length < total) return [];
  let points = rows.filter((r) => r[0] !== null).sort((a, b) => Number(a[0]) - Number(b[0]));
  // The first and last week or month are often cut short by the period of the file.
  if (groupBy.bucket !== "day") points = points.slice(1, -1);

  // Empty periods are not filled in when the dates span too long, and then "the same weekday" has no meaning.
  const keys = points.map((r) => Number(r[0]));
  const step = { day: DAY, week: 7 * DAY, month: 0 }[groupBy.bucket];
  if (step && keys.at(-1)! - keys[0] !== (keys.length - 1) * step) return [];

  const cycle = groupBy.bucket === "day" ? 7 : 1;
  const values = points.map((r) => r[1] as number | null);
  if (!measures[0] || measures[0].fn === "count") {
    // One day without rows is a finding. Four cycles without any are a hole in the data, or a mistyped year.
    for (let from = 0; from < values.length; from++) {
      let to = from;
      while (values[to] === 0) to++;
      if (to - from >= 4 * cycle) values.fill(null, from, to);
      from = to;
    }
  }
  return findAnomalies(values, cycle).map(({ index, score }) => ({ key: keys[index], score }));
}

export const SHIFT_METHOD =
  "Every split of the daily means into a before and an after is tried, and the one with the least squared error is kept. " +
  "It is reported only when both sides have at least 14 days, the medians differ by more than 3 robust standard deviations, and a step fits better than a straight line.";

const MIN_SIDE = 14;

/** The single best place to split a series into two levels, or null when no step stands out. */
export function findShift(raw: number[]): number | null {
  const n = raw.length;
  if (n < 2 * MIN_SIDE) return null;
  // Pull extreme points in, so that one bad day cannot decide where the split goes.
  const center = median(raw);
  const reach = 10 * mad(raw, center);
  const values = reach > 0 ? raw.map((v) => Math.min(center + reach, Math.max(center - reach, v))) : raw;

  const mean = values.reduce((sum, v) => sum + v, 0) / n;
  let left = 0;
  let best = 0;
  let split = 0;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    // `left` is the running sum of deviations; the gain is how much squared error a split here removes.
    if (i >= MIN_SIDE && n - i >= MIN_SIDE) {
      const gain = (left * left * n) / (i * (n - i));
      if (gain > best) [best, split] = [gain, i];
    }
    left += values[i] - mean;
    sxy += (i - (n - 1) / 2) * (values[i] - mean);
    sxx += (i - (n - 1) / 2) ** 2;
  }
  if (split === 0 || best <= (sxy * sxy) / sxx) return null;

  const before = median(values.slice(0, split));
  const after = median(values.slice(split));
  const noise = mad(values.map((v, i) => v - (i < split ? before : after)), 0) / 0.6745;
  return Math.abs(after - before) > 3 * noise ? split : null;
}
