import { describe, expect, test } from "vitest";
import { loadCsv } from "./dataset";
import { MAX_LIMIT, parseQuery, queryText, runQuery, type Cell, type Filter, type Fn, type Op, type Query } from "./query";
import { query } from "./statements";
import { bucketStart, readIsoDate, readNumber, type Bucket } from "./values";

const { table } = await loadCsv([
  "day,shop,amount,paid\n" +
    "2025-01-30,A,10,yes\n" +
    "2025-01-30,A,30,no\n" +
    "2025-02-02,B,,yes\n" + // missing amount
    "2025-02-02,B,TBC,yes\n" + // unreadable amount
    "2025-02-03,A,20,Y\n" +
    ",,5,no\n" + // missing day and shop
    "2025-02-05,C,-4,\n",
]);
const run = (q: Partial<Query>) => runQuery(table, query(q));
const where = (column: string, op: Op, value = ""): number[] => run({ filters: [{ column, op, value }] }).rowNumbers!;
const byShop = (fn: Fn) => run({ groupBy: { column: "shop" }, measures: [{ fn, column: "amount" }] });

describe("aggregates", () => {
  test.each<[Fn, Cell[]]>([
    ["count", [3, 0, 1, 1]],
    ["sum", [60, null, -4, 5]],
    ["mean", [20, null, -4, 5]],
    ["median", [20, null, -4, 5]],
    ["min", [10, null, -4, 5]],
    ["max", [30, null, -4, 5]],
  ])("%s by shop: B has rows but no usable amount", (fn, expected) => {
    const result = byShop(fn);
    expect(result.rows.map((r) => r[0])).toEqual(["A", "B", "C", null]);
    expect(result.rows.map((r) => r[1])).toEqual(expected);
    expect(result.skipped).toEqual([2]);
  });

  test("count without a column counts rows", () => {
    expect(run({ groupBy: { column: "shop" }, measures: [{ fn: "count" }] }).rows).toEqual([["A", 3], ["B", 2], ["C", 1], [null, 1]]);
  });

  test("nothing matches: counts are 0 and the rest have no value", () => {
    const none: Filter[] = [{ column: "shop", op: "eq", value: "Z" }];
    const measures = (["count", "sum", "mean", "median", "min", "max"] as Fn[]).map((fn) => ({ fn, column: "amount" }));
    expect(run({ filters: none, measures }).rows).toEqual([[0, null, null, null, null, null]]);
    expect(run({ filters: none, measures, groupBy: { column: "shop" } }).rows).toEqual([]);
  });

  test("an even number of values has the mean of the middle two as median", async () => {
    const { table } = await loadCsv(["x\n4\n1\n3\n2\n"]);
    expect(runQuery(table, query({ measures: [{ fn: "median", column: "x" }] })).rows).toEqual([[2.5]]);
  });

  test("sums carry the rounding error", async () => {
    const { table } = await loadCsv(["x\n" + "0.1\n".repeat(10)]);
    expect(runQuery(table, query({ measures: [{ fn: "sum", column: "x" }] })).rows).toEqual([[1]]);
  });

  test("min and max of a date stay dates", () => {
    const { columns, rows } = run({ measures: [{ fn: "min", column: "day" }] });
    expect(columns[0].kind).toBe("date");
    expect(rows).toEqual([[Date.UTC(2025, 0, 30)]]);
  });
});

describe("grouping by date", () => {
  const group = (bucket: Bucket, filters: Filter[] = []) =>
    run({ filters, groupBy: { column: "day", bucket }, measures: [{ fn: "count" }, { fn: "sum", column: "amount" }] }).rows.map(([key, ...rest]) => [
      key === null ? null : new Date(key as number).toISOString().slice(0, 10),
      ...rest,
    ]);

  test("days without rows appear with a count of 0 and no sum", () => {
    expect(group("day")).toEqual([
      ["2025-01-30", 2, 40],
      ["2025-01-31", 0, null],
      ["2025-02-01", 0, null],
      ["2025-02-02", 2, null],
      ["2025-02-03", 1, 20],
      ["2025-02-04", 0, null],
      ["2025-02-05", 1, -4],
      [null, 1, 5],
    ]);
  });
  test("weeks start on Monday", () => expect(group("week")).toEqual([["2025-01-27", 4, 40], ["2025-02-03", 2, 16], [null, 1, 5]]));
  test("months", () => expect(group("month", [{ column: "day", op: "present", value: "" }])).toEqual([["2025-01-01", 2, 40], ["2025-02-01", 4, 16]]));
});

describe("filters", () => {
  test.each<[string, Op, string, number[]]>([
    ["amount", "eq", "10.0", [1]],
    ["amount", "neq", "10", [2, 5, 6, 7]],
    ["amount", "gt", "10", [2, 5]],
    ["amount", "gte", "10", [1, 2, 5]],
    ["amount", "lt", "5", [7]],
    ["amount", "lte", "5", [6, 7]],
    ["amount", "between", "5 to 20", [1, 5, 6]],
    ["amount", "outside", "5 to 20", [2, 7]],
    ["amount", "missing", "", [3]],
    ["amount", "present", "", [1, 2, 4, 5, 6, 7]],
    ["amount", "misfit", "", [4]],
    ["day", "eq", "2025-02", [3, 4, 5, 7]],
    ["day", "gt", "2025-01", [3, 4, 5, 7]],
    ["day", "lte", "2025-02-02", [1, 2, 3, 4]],
    ["day", "between", "2025-01-30 to 2025-02-02", [1, 2, 3, 4]],
    ["shop", "eq", "A", [1, 2, 5]],
    ["shop", "neq", "A", [3, 4, 7]],
    ["shop", "contains", "a", [1, 2, 5]],
    ["paid", "eq", "true", [1, 3, 4, 5]],
  ])("%s %s %s", (column, op, value, rows) => expect(where(column, op, value)).toEqual(rows));

  test("several filters must all pass", () => {
    expect(run({ filters: [{ column: "shop", op: "eq", value: "A" }, { column: "amount", op: "gt", value: "15" }] }).rowNumbers).toEqual([2, 5]);
  });
});

describe("sorting and limits", () => {
  test("empty values go last in both directions", () => {
    const sums = (desc: boolean) => run({ groupBy: { column: "shop" }, measures: [{ fn: "sum", column: "amount" }], sort: { column: 1, desc } }).rows.map((r) => r[1]);
    expect(sums(false)).toEqual([-4, 5, 60, null]);
    expect(sums(true)).toEqual([60, 5, -4, null]);
  });

  test("listed rows sort by value, not by text, and keep file order on ties", () => {
    const rows = (column: number, desc: boolean) => run({ sort: { column, desc } }).rowNumbers;
    expect(rows(2, false)).toEqual([7, 6, 1, 5, 2, 3, 4]);
    expect(rows(1, true)).toEqual([7, 3, 4, 1, 2, 5, 6]);
  });

  test("the limit cuts the result but reports the full size", () => {
    expect(run({ limit: 2 })).toMatchObject({ total: 7, matched: 7, rowNumbers: [1, 2] });
  });
});

test.each<[string, Partial<Query>, RegExp]>([
  ["unknown column", { filters: [{ column: "nope", op: "eq", value: "1" }] }, /no column named "nope"/],
  ["text where a number belongs", { filters: [{ column: "amount", op: "gt", value: "ten" }] }, /"ten" is not a number/],
  ["bad date", { filters: [{ column: "day", op: "eq", value: "2025-02-30" }] }, /not a date/],
  ["empty value", { filters: [{ column: "shop", op: "eq", value: " " }] }, /Enter a value/],
  ["half a range", { filters: [{ column: "amount", op: "between", value: "5" }] }, /two values/],
  ["filter that does not suit the type", { filters: [{ column: "shop", op: "gt", value: "A" }] }, /does not apply/],
  ["sum of text", { measures: [{ fn: "sum", column: "shop" }] }, /Cannot take the sum/],
  ["bucket on text", { groupBy: { column: "shop", bucket: "day" } }, /not a date column/],
  ["sort outside the result", { measures: [{ fn: "count" }], sort: { column: 5, desc: true } }, /sort column/],
  ["limit too high", { limit: MAX_LIMIT + 1 }, /limit must be/],
])("rejects: %s", (_, q, reason) => expect(() => run(q)).toThrow(reason));

test("the query reads as SQL", () => {
  const q = query({
    filters: [{ column: "shop name", op: "eq", value: "Ana's" }, { column: "amount", op: "between", value: "5 to 20" }, { column: "day", op: "missing", value: "" }],
    groupBy: { column: "day", bucket: "month" },
    measures: [{ fn: "sum", column: "amount" }],
    sort: { column: 1, desc: true },
    limit: 10,
  });
  expect(queryText(q)).toBe(
    "SELECT month(day), sum(amount)\nWHERE \"shop name\" = 'Ana''s' AND amount BETWEEN 5 AND 20 AND day IS MISSING\nGROUP BY month(day)\nORDER BY sum(amount) DESC\nLIMIT 10",
  );
  expect(queryText(query({ sort: { column: 1, desc: false } }), ["day", "shop name"])).toBe('SELECT *\nORDER BY "shop name"\nLIMIT 1000');
});

describe("queries from a shared link", () => {
  test("a valid one survives the round trip", () => {
    const q = query({ filters: [{ column: "a", op: "gt", value: "1" }], groupBy: { column: "b" }, measures: [{ fn: "count" }], sort: { column: 0, desc: true } });
    expect(parseQuery(JSON.stringify(q))).toEqual(q);
  });
  test.each([
    "", "null", "[]", "{}", '{"filters":[]}',
    JSON.stringify({ ...query({}), limit: "5" }),
    JSON.stringify({ ...query({}), filters: [{ column: "a", op: "toString", value: "" }] }),
    JSON.stringify({ ...query({}), measures: [{ fn: "drop" }] }),
    JSON.stringify({ ...query({}), measures: [{ fn: "sum" }] }),
    JSON.stringify({ ...query({}), groupBy: { column: "a", bucket: "year" } }),
    JSON.stringify({ ...query({}), sort: { column: 0.5, desc: true } }),
  ])("refuses %s", (json) => expect(parseQuery(json)).toBeNull());
});

test("300 random queries match a plain row-by-row calculation", async () => {
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const choose = <T>(items: readonly T[]) => items[next(items.length)];

  const records = Array.from({ length: 400 }, () => ({
    k: choose(["a", "b", "c", "d d", ""]),
    n: choose(["", "TBC", ...Array.from({ length: 30 }, () => String((next(4000) - 1000) / 8))]),
    d: choose(["", `2025-0${1 + next(3)}-${10 + next(18)}`]),
  }));
  const { table } = await loadCsv(["k,n,d\n" + records.map((r) => `${r.k},${r.n},${r.d}\n`).join("")]);
  expect(table.columns.map((c) => c.type)).toEqual(["category", "number", "date", "boolean"]);

  const pass = {
    eq: (x: number, v: number) => x === v,
    neq: (x: number, v: number) => x !== v && !Number.isNaN(x),
    gt: (x: number, v: number) => x > v,
    gte: (x: number, v: number) => x >= v,
    lt: (x: number, v: number) => x < v,
    lte: (x: number, v: number) => x <= v,
  };
  const reduce: Record<Fn, (xs: number[]) => number> = {
    count: (xs) => xs.length,
    sum: (xs) => xs.reduce((a, b) => a + b),
    mean: (xs) => xs.reduce((a, b) => a + b) / xs.length,
    median: (xs) => (xs.sort((a, b) => a - b), (xs[(xs.length - 1) >> 1] + xs[xs.length >> 1]) / 2),
    min: (xs) => Math.min(...xs),
    max: (xs) => Math.max(...xs),
  };

  for (let i = 0; i < 300; i++) {
    const op = choose(["eq", "neq", "gt", "gte", "lt", "lte"] as const);
    const value = choose(records).n.replace(/^(TBC)?$/, "0");
    const fn = choose(["count", "sum", "mean", "median", "min", "max"] as const);
    const bucket = choose(["day", "week", "month"] as const);
    const [byDate, onlyWithKey] = [next(2) === 1, next(2) === 1];

    const groups = new Map<Cell, number[]>();
    for (const r of records) {
      const x = readNumber(r.n);
      if (!pass[op](x, Number(value)) || (onlyWithKey && r.k === "")) continue;
      const key = byDate ? (r.d ? bucketStart(readIsoDate(r.d), bucket) : null) : r.k || null;
      groups.set(key, [...(groups.get(key) ?? []), x]);
    }

    const { rows } = runQuery(table, query({
      filters: [{ column: "n", op, value }, ...(onlyWithKey ? [{ column: "k", op: "present" as Op, value: "" }] : [])],
      groupBy: byDate ? { column: "d", bucket } : { column: "k" },
      measures: [{ fn, column: "n" }],
    }));
    const actual = new Map(rows.map((r) => [r[0], r[1]]));
    for (const [key, xs] of groups) expect(actual.get(key), `${fn} where n ${op} ${value}`).toBe(reduce[fn](xs));
    for (const [key, x] of actual) if (!groups.has(key)) expect(x).toBe(fn === "count" ? 0 : null); // an empty day, week or month
  }
});
