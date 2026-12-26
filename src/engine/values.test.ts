import { afterEach, describe, expect, test, vi } from "vitest";
import { bucketStart, formatDate, formatNumber, isMissing, nextBucket, readBoolean, readCommaNumber, readIsoDate, readNumber, readPeriod, READERS } from "./values";

afterEach(() => vi.unstubAllEnvs());

test.each([
  ["1234.5", 1234.5], ["1,234.50", 1234.5], ["-12", -12], ["+3", 3], ["$1,000", 1000], ["-€5.20", -5.2], [".5", 0.5], ["1e3", 1000], [" 7 ", 7], ["0", 0], ["0.10", 0.1],
  ["", NaN], ["12O.50", NaN], ["1,23", NaN], ["00123", NaN], ["0x10", NaN], ["Infinity", NaN], ["1.2.3", NaN], ["12 34", NaN], ["12345678901234567890", NaN],
])("number %j reads as %d", (text, expected) => expect(readNumber(text)).toBe(expected));

test("decimal commas", () => {
  expect(readCommaNumber("1.234,56")).toBe(1234.56);
  expect(readCommaNumber("1.5")).toBeNaN();
});

test.each([
  ["2025-03-01", "2025-03-01"],
  ["2025/3/1 9:05", "2025-03-01 09:05"],
  ["2025-03-01T00:30:00+08:00", "2025-02-28 16:30"],
  ["2025-03-01T00:30:00Z", "2025-03-01 00:30"],
])("date %s is %s in UTC", (text, expected) => expect(formatDate(readIsoDate(text))).toBe(expected));

test.each(["2025-02-29", "2025-13-01", "2025-01-01 24:00", "2025-01-01 10:75", "20250101", "soon"])("%s is not a date", (text) => expect(readIsoDate(text)).toBeNaN());

test("slashed dates", () => {
  const read = (format: string, text: string) => formatDate(READERS.find((r) => r.format === format)!.read(text));
  expect(read("MM/DD/YYYY", "03/04/2025 1:15 PM")).toBe("2025-03-04 13:15");
  expect(read("DD/MM/YYYY", "03/04/2025 12:00 AM")).toBe("2025-04-03");
});

test("booleans and missing values", () => {
  expect(["Yes", "false", "y", "1"].map(readBoolean)).toEqual([1, 0, 1, NaN]);
  expect(["", "  ", "NULL", "n/a", "NaN"].every(isMissing)).toBe(true);
  expect(isMissing("NA")).toBe(false);
});

describe("buckets are in UTC whatever the machine's time zone", () => {
  test.each([["UTC", 23], ["Asia/Manila", 7], ["America/Los_Angeles", 15]])("%s", (tz, localHour) => {
    vi.stubEnv("TZ", tz);
    const late = Date.UTC(2025, 11, 31, 23, 59);
    expect(new Date(late).getHours()).toBe(localHour); // the zone really changed
    expect(formatDate(bucketStart(late, "day"), "day")).toBe("2025-12-31");
    expect(formatDate(bucketStart(late, "week"), "week")).toBe("2025-12-29"); // a Monday
    expect(formatDate(bucketStart(late, "month"), "month")).toBe("2025-12");
    expect(formatDate(nextBucket(bucketStart(late, "month"), "month"), "month")).toBe("2026-01");
  });

  test("weeks start on Monday, before 1970 as well", () => {
    for (const day of ["2025-03-03", "1969-12-29", "1960-02-29"]) {
      const monday = readIsoDate(day);
      for (let d = 0; d < 7; d++) expect(bucketStart(monday + d * 86_400_000 + 5, "week")).toBe(monday);
    }
  });
});

test("filter values stand for whole periods", () => {
  expect(readPeriod("2024-02")!.map((ms) => new Date(ms).toISOString())).toEqual(["2024-02-01T00:00:00.000Z", "2024-02-29T23:59:59.999Z"]);
  expect(readPeriod("2025-11-28")).toEqual([Date.UTC(2025, 10, 28), Date.UTC(2025, 10, 29) - 1]);
  expect(readPeriod("2025-11-28 10:00")).toEqual([Date.UTC(2025, 10, 28, 10), Date.UTC(2025, 10, 28, 10)]);
  expect(readPeriod("yesterday")).toBeNull();
});

test("number display", () => {
  expect([1234567.891, 0.012345, -0.5, 0].map(formatNumber)).toEqual(["1,234,567.89", "0.0123", "-0.5", "0"]);
});
