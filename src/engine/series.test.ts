import { describe, expect, test } from "vitest";
import { findAnomalies, findShift } from "./series";

/** Small repeatable noise, no random generator needed. */
const noise = (i: number) => ((i * 7919) % 13) - 6;
const weekly = Array.from({ length: 120 }, (_, i) => (i % 7 < 2 ? 160 : 100) + noise(i));

describe("anomalies", () => {
  test("weekends are not anomalies when compared with other weekends", () => {
    expect(findAnomalies(weekly, 7)).toEqual([]);
  });

  test("finds a rise and a drop", () => {
    const values = [...weekly];
    values[45] = 330;
    values[80] = 10;
    expect(findAnomalies(values, 7).map((a) => [a.index, Math.sign(a.score)])).toEqual([[45, 1], [80, -1]]);
  });

  test("a spike in a flat series is found although the MAD is zero", () => {
    const flat = Array<number>(60).fill(0);
    flat[30] = 5;
    expect(findAnomalies(flat, 7).map((a) => a.index)).toEqual([30]);
    expect(findAnomalies(Array(60).fill(3), 7)).toEqual([]);
  });

  test("periods without a value are skipped, not read as zero", () => {
    const values: (number | null)[] = [...weekly];
    values.fill(null, 50, 53);
    expect(findAnomalies(values, 7)).toEqual([]);
  });

  test("says nothing about a short series", () => {
    expect(findAnomalies([1, 2, 1, 90, 1], 1)).toEqual([]);
  });
});

describe("lasting change", () => {
  const step = Array.from({ length: 100 }, (_, i) => (i < 60 ? 30 : 60) + noise(i) / 2);

  test("finds where the level moves", () => expect(findShift(step)).toBe(60));
  test("one extreme point does not move the split", () => {
    const values = [...step];
    values[20] = 5000;
    expect(findShift(values)).toBe(60);
  });
  test("a steady trend is not a step", () => expect(findShift(Array.from({ length: 100 }, (_, i) => i + noise(i) / 2))).toBeNull());
  test("noise alone is not a step", () => expect(findShift(weekly)).toBeNull());
  test("a constant or short series has none", () => {
    expect(findShift(Array(100).fill(4))).toBeNull();
    expect(findShift([1, 1, 1, 9, 9, 9])).toBeNull();
  });
});
