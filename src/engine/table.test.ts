import { describe, expect, test } from "vitest";
import { loadCsv } from "./dataset";
import { mad, median, usualRange } from "./stats";
import { LIMITS, TableBuilder, type Column } from "./table";

const load = async (text: string) => loadCsv([text]);
const column = async (values: string[], name = "x"): Promise<Column> =>
  (await load(`${name},n\n` + values.map((v, i) => `"${v}",${i}\n`).join(""))).table.columns[0];
const repeat = (value: string, n: number) => Array<string>(n).fill(value);

describe("type inference", () => {
  test.each([
    ["number", "1,234.56", ["1", "2.5", "1,000", "-4"]],
    ["number", "1.234,56", ["1,5", "2,75", "1.000,00"]],
    ["date", "YYYY-MM-DD", ["2025-01-01", "2025-02-28 10:00"]],
    ["date", "MM/DD/YYYY", ["01/31/2025", "02/03/2025"]],
    ["date", "DD/MM/YYYY", ["31/01/2025", "02/03/2025"]],
    ["boolean", "yes/no", ["yes", "No", "TRUE", "n"]],
    ["category", null, ["red", "blue", "red", "blue", "red"]],
    ["text", null, ["one thing", "another thing", "a third"]],
  ])("%s %s", async (type, format, values) => {
    expect(await column(values)).toMatchObject({ type, format, misfits: 0 });
  });

  test("identifiers: by name, or unique codes without spaces", async () => {
    expect((await column(["1", "2", "3"], "customer_id")).type).toBe("id");
    expect((await column(["1", "2", "3"], "customerId")).type).toBe("id");
    expect((await column(["1", "2", "3"], "paid")).type).toBe("number");
    expect((await column(Array.from({ length: 30 }, (_, i) => `K-${i}`))).type).toBe("id");
    expect((await column(repeat("00123", 3).concat("00456"))).type).toBe("category"); // leading zeros are codes
  });

  test("counts the values that do not fit and leaves missing ones out", async () => {
    const c = await column(["1", "2", "3", "TBC", "", "n/a"]);
    expect(c).toMatchObject({ type: "number", present: 4, misfits: 1, distinct: 4 });
    expect(c.stats).toMatchObject({ min: 1, median: 2, max: 3 });
  });

  test("half numbers and half words is not a number column", async () => {
    expect((await column(["1", "2", "a", "b"])).type).toBe("text");
  });

  test("dates that fit both orders are flagged", async () => {
    const { table, notes } = await load("due,n\n01/02/2025,1\n03/04/2025,2\n");
    expect(table.columns[0]).toMatchObject({ format: "MM/DD/YYYY", ambiguous: true });
    expect(notes[0]).toMatch(/fits both/);
  });

  test("a column with no values", async () => {
    expect(await column(["", "", ""])).toMatchObject({ type: "text", present: 0, distinct: 0, stats: null });
  });
});

describe("file shape", () => {
  test("short and long rows are kept and reported, with the extra cells", async () => {
    const { table } = await load("a,b,c\n1,2,3\n4\n5,6,7,8,9\n");
    expect(table.rowCount).toBe(3);
    const check = table.columns.find((c) => c.name === "(cell count)")!;
    expect(Array.from(check.codes, (code) => check.dict[code])).toEqual(["as expected", "2 cells short", "2 cells extra: 8, 9"]);
  });

  test("blank and repeated headers get usable names; blank lines are counted", async () => {
    const { table, notes } = await load("a,,a\n1,2,3\n\n4,5,6\n");
    expect(table.columns.map((c) => c.name)).toEqual(["a", "Column 2", "a (2)"]);
    expect(table.rowCount).toBe(2);
    expect(notes).toEqual(["1 blank line was skipped."]);
  });

  test("a blank line in a one-column file is a missing value", async () => {
    expect((await load("a\n1\n\n2\n")).table.columns[0]).toMatchObject({ present: 2 });
  });

  test.each([
    ["empty", "", /empty/],
    ["header only", "a,b\n", /no data rows/],
    ["binary", "PK\0\0", /not a text file/],
    ["too many columns", Array(LIMITS.columns + 1).fill("a").join(",") + "\n1\n", /The limit is 100/],
  ])("%s file is refused with a reason", async (_, text, reason) => {
    await expect(load(text)).rejects.toThrow(reason);
  });

  test("stops at the row limit", () => {
    const builder = new TableBuilder();
    builder.add(["a"]);
    builder.rows = LIMITS.rows;
    expect(() => builder.add(["1"])).toThrow(/more than 1,000,000 rows/);
  });
});

describe("outliers by median absolute deviation", () => {
  test("median and MAD", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(mad([1, 1, 2, 2, 4, 6, 9])).toBe(1);
  });

  test("one huge value does not hide a smaller one, as it would with a standard deviation", () => {
    const values = [...Array.from({ length: 40 }, (_, i) => 50 + (i % 9)), 120, 1_000_000];
    const mean = values.reduce((a, b) => a + b) / values.length;
    const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
    expect(120).toBeLessThan(mean + 3 * sd);

    const { low, high } = usualRange(Float64Array.from(values).sort())!;
    expect(values.filter((v) => v < low || v > high)).toEqual([120, 1_000_000]);
  });

  test("does not guess when over half the values are equal, or there are few", () => {
    expect(usualRange([...Array(30).fill(1), 2, 3])).toBeNull();
    expect(usualRange([1, 2, 3, 400])).toBeNull();
  });
});
