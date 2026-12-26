import { medianOfSorted } from "./stats";
import type { Column, ColumnType, Table } from "./table";
import { bucketStart, nextBucket, readBoolean, readNumber, readPeriod, type Bucket } from "./values";

export type Op = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "between" | "outside" | "contains" | "missing" | "present" | "misfit";
export type Fn = "count" | "sum" | "mean" | "median" | "min" | "max";
export type Filter = { column: string; op: Op; value: string };
/** `count` without a column counts rows; with one, it counts rows that have a usable value. */
export type Measure = { fn: Fn; column?: string };
export type Query = {
  /** Joined with AND. */
  filters: Filter[];
  groupBy: { column: string; bucket?: Bucket } | null;
  /** With no measures and no group, the query lists matching rows. */
  measures: Measure[];
  /** `column` is a position in the result, not in the table. */
  sort: { column: number; desc: boolean } | null;
  limit: number;
};

export type Cell = string | number | null;
export type ResultColumn = { name: string; kind: "number" | "date" | "raw"; numeric: boolean; bucket?: Bucket };
export type QueryResult = {
  columns: ResultColumn[];
  rows: Cell[][];
  /** Row numbers in the file (1 is the first row after the header), when the query lists rows. */
  rowNumbers: number[] | null;
  /** Groups, or matching rows when listing, before the limit. */
  total: number;
  /** Rows that passed the filters. */
  matched: number;
  /** Per measure: matching rows left out because the value was missing or not readable. */
  skipped: number[];
};

export const MAX_LIMIT = 10_000;
const MAX_FILLED_BUCKETS = 10_000;

const RANGE_OPS: Op[] = ["eq", "neq", "gt", "gte", "lt", "lte", "between", "outside", "missing", "present", "misfit"];
const TEXT_OPS: Op[] = ["eq", "neq", "contains", "missing", "present"];

export function opsFor(type: ColumnType): Op[] {
  if (type === "number" || type === "date") return RANGE_OPS;
  return type === "boolean" ? ["eq", "neq", "missing", "present", "misfit"] : TEXT_OPS;
}

export const needsValue = (op: Op) => op !== "missing" && op !== "present" && op !== "misfit";

export function fnsFor(type: ColumnType): Fn[] {
  if (type === "number") return ["count", "sum", "mean", "median", "min", "max"];
  return type === "date" ? ["count", "min", "max"] : ["count"];
}

function findColumn(table: Table, name: string): Column {
  const column = table.columns.find((c) => c.name === name);
  if (!column) throw new Error(`There is no column named "${name}" in this dataset.`);
  return column;
}

/** Inclusive bounds a filter value stands for. */
function readRange(column: Column, text: string): [number, number] {
  if (column.type === "date") {
    const period = readPeriod(text);
    if (!period) throw new Error(`"${text}" is not a date. Use YYYY-MM-DD, or YYYY-MM for a whole month.`);
    return period;
  }
  const value = column.type === "boolean" ? readBoolean(text) : readNumber(text);
  if (Number.isNaN(value)) throw new Error(`"${text}" is not a ${column.type === "boolean" ? "yes/no value" : "number"}.`);
  return [value, value];
}

/** Tests each distinct value once and returns one pass/fail byte per code. */
function compileFilter(column: Column, { op, value }: Filter): Uint8Array {
  const { dict, missing, nums } = column;
  const each = (test: (code: number) => boolean) => Uint8Array.from(dict, (_, code) => (test(code) ? 1 : 0));

  if (!opsFor(column.type).includes(op)) throw new Error(`The filter on "${column.name}" does not apply to a ${column.type} column.`);
  if (op === "missing") return each((c) => missing[c] === 1);
  if (op === "present") return each((c) => missing[c] === 0);
  if (op === "misfit") return each((c) => missing[c] === 0 && Number.isNaN(nums![c]));
  if (value.trim() === "") throw new Error(`Enter a value for the filter on "${column.name}".`);

  if (op === "contains") {
    const needle = value.toLowerCase();
    return each((c) => missing[c] === 0 && dict[c].toLowerCase().includes(needle));
  }
  if (!nums) return each((c) => missing[c] === 0 && (dict[c] === value) === (op === "eq"));

  let [low, high]: [number, number] = [0, 0];
  if (op === "between" || op === "outside") {
    const parts = value.split(/\s+to\s+/i);
    if (parts.length !== 2) throw new Error(`Write the range for "${column.name}" as two values with "to" between them.`);
    low = readRange(column, parts[0])[0];
    high = readRange(column, parts[1])[1];
  } else {
    [low, high] = readRange(column, value);
  }
  // Every comparison with NaN is false, so missing values and misfits never pass, not even for neq or outside.
  const tests: Partial<Record<Op, (x: number) => boolean>> = {
    eq: (x) => x >= low && x <= high,
    neq: (x) => x < low || x > high,
    gt: (x) => x > high,
    gte: (x) => x >= low,
    lt: (x) => x < low,
    lte: (x) => x <= high,
    between: (x) => x >= low && x <= high,
    outside: (x) => x < low || x > high,
  };
  const test = tests[op]!;
  return each((c) => test(nums[c]));
}

function matchRows(table: Table, filters: Filter[]): Uint32Array {
  const compiled = filters.map((filter) => {
    const column = findColumn(table, filter.column);
    return { codes: column.codes, pass: compileFilter(column, filter) };
  });
  const rows = new Uint32Array(table.rowCount);
  let n = 0;
  row: for (let r = 0; r < table.rowCount; r++) {
    for (const { codes, pass } of compiled) if (!pass[codes[r]]) continue row;
    rows[n++] = r;
  }
  return rows.subarray(0, n);
}

/** Maps every distinct value to a group once; the row loop is then two array reads. */
function groupRows(column: Column, bucket: Bucket | undefined, rows: Uint32Array) {
  if (bucket && column.type !== "date") throw new Error(`"${column.name}" is not a date column, so it cannot be grouped by ${bucket}.`);
  const { dict, missing, nums, type, codes } = column;
  const keyOf = (code: number): Cell => {
    if (missing[code]) return null;
    if (!nums) return dict[code];
    if (Number.isNaN(nums[code])) return null;
    if (type === "boolean") return nums[code] ? "yes" : "no";
    return bucket ? bucketStart(nums[code], bucket) : nums[code];
  };

  const groupOfCode = new Int32Array(dict.length).fill(-1);
  const groupOfKey = new Map<Cell, number>();
  const groupOfRow = new Int32Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const code = codes[rows[i]];
    if (groupOfCode[code] < 0) {
      const key = keyOf(code);
      if (!groupOfKey.has(key)) groupOfKey.set(key, groupOfKey.size);
      groupOfCode[code] = groupOfKey.get(key)!;
    }
    groupOfRow[i] = groupOfCode[code];
  }

  // Days, weeks or months with no rows are results too: without them a gap looks like a steady line.
  if (bucket) {
    let first = Infinity;
    let last = -Infinity;
    for (const key of groupOfKey.keys()) {
      if (typeof key !== "number") continue;
      first = Math.min(first, key);
      last = Math.max(last, key);
    }
    const empty: number[] = [];
    for (let at = first; at < last && empty.length <= MAX_FILLED_BUCKETS; at = nextBucket(at, bucket)) {
      if (!groupOfKey.has(at)) empty.push(at);
    }
    if (empty.length <= MAX_FILLED_BUCKETS) for (const key of empty) groupOfKey.set(key, groupOfKey.size);
  }
  return { keys: [...groupOfKey.keys()], groupOfRow };
}

/** One value per group. A group with no usable value gives null, as in SQL, except for counts. */
function aggregate(fn: Fn, column: Column | null, rows: Uint32Array, groupOfRow: Int32Array, groups: number) {
  const counts = new Uint32Array(groups);
  if (!column) {
    for (let i = 0; i < rows.length; i++) counts[groupOfRow[i]]++;
    return { values: Array.from(counts), skipped: 0 };
  }
  if (!fnsFor(column.type).includes(fn)) throw new Error(`Cannot take the ${fn} of "${column.name}": it is a ${column.type} column.`);

  const { codes } = column;
  const nums = column.nums ?? Float64Array.from(column.missing, (m) => (m ? NaN : 0));
  const totals = new Float64Array(groups).fill(fn === "min" ? Infinity : fn === "max" ? -Infinity : 0);
  // Neumaier summation: carries the rounding error, so 0.1 added ten times gives 1.
  const carry = new Float64Array(groups);
  let skipped = 0;
  for (let i = 0; i < rows.length; i++) {
    const x = nums[codes[rows[i]]];
    if (Number.isNaN(x)) {
      skipped++;
      continue;
    }
    const g = groupOfRow[i];
    counts[g]++;
    if (fn === "min") totals[g] = Math.min(totals[g], x);
    else if (fn === "max") totals[g] = Math.max(totals[g], x);
    else {
      const sum = totals[g] + x;
      carry[g] += Math.abs(totals[g]) >= Math.abs(x) ? totals[g] - sum + x : x - sum + totals[g];
      totals[g] = sum;
    }
  }
  if (fn === "count") return { values: Array.from(counts), skipped };

  if (fn === "median") {
    // Lay the values out group by group in one array, then sort each slice.
    const ends = new Uint32Array(groups);
    let at = 0;
    for (let g = 0; g < groups; g++) {
      ends[g] = at;
      at += counts[g];
    }
    const laid = new Float64Array(at);
    for (let i = 0; i < rows.length; i++) {
      const x = nums[codes[rows[i]]];
      if (!Number.isNaN(x)) laid[ends[groupOfRow[i]]++] = x;
    }
    for (let g = 0; g < groups; g++) totals[g] = medianOfSorted(laid.subarray(ends[g] - counts[g], ends[g]).sort());
  }
  const values = Array.from(totals, (total, g): number | null => {
    if (counts[g] === 0) return null;
    if (fn === "sum") return total + carry[g];
    return fn === "mean" ? (total + carry[g]) / counts[g] : total;
  });
  return { values, skipped };
}

const collator = new Intl.Collator("en", { numeric: true });

function compareCells(a: Cell, b: Cell, desc: boolean): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1; // nothing sorts last either way
  const order = typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b));
  return desc ? -order : order;
}

export const measureName = ({ fn, column }: Measure) => (column ? `${fn}(${column})` : "rows");

export function runQuery(table: Table, query: Query): QueryResult {
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > MAX_LIMIT) {
    throw new Error(`The limit must be a whole number from 1 to ${MAX_LIMIT.toLocaleString("en-US")}.`);
  }
  const rows = matchRows(table, query.filters);
  if (!query.groupBy && query.measures.length === 0) return listRows(table, query, rows);

  const by = query.groupBy && findColumn(table, query.groupBy.column);
  const { keys, groupOfRow } = by
    ? groupRows(by, query.groupBy!.bucket, rows)
    : { keys: [null], groupOfRow: new Int32Array(rows.length) };
  const measures = query.measures.length ? query.measures : [{ fn: "count" } as Measure];
  const results = measures.map((m) => ({
    ...aggregate(m.fn, m.column === undefined ? null : findColumn(table, m.column), rows, groupOfRow, keys.length),
    column: {
      name: measureName(m),
      kind: m.column && m.fn !== "count" && findColumn(table, m.column).type === "date" ? "date" : "number",
      numeric: true,
    } as ResultColumn,
  }));

  const columns = results.map((r) => r.column);
  if (by) {
    const typed = by.type === "number" || by.type === "date";
    columns.unshift({ name: by.name, kind: typed ? (by.type as "number" | "date") : "raw", numeric: by.type === "number", bucket: query.groupBy!.bucket });
  }
  const sort = readSort(query, columns.length) ?? { column: 0, desc: false };
  const out = keys.map((key, g) => (by ? [key, ...results.map((r) => r.values[g])] : results.map((r) => r.values[g])));
  out.sort((a, b) => compareCells(a[sort.column], b[sort.column], sort.desc));
  return {
    columns,
    rows: out.slice(0, query.limit),
    rowNumbers: null,
    total: out.length,
    matched: rows.length,
    skipped: results.map((r) => r.skipped),
  };
}

function listRows(table: Table, query: Query, matches: Uint32Array): QueryResult {
  const { columns } = table;
  const sort = readSort(query, columns.length);
  let rows = matches;
  if (sort) {
    const { codes, dict, missing, nums } = columns[sort.column];
    const value = (code: number): Cell => (missing[code] ? null : nums ? (Number.isNaN(nums[code]) ? null : nums[code]) : dict[code]);
    // Rank the distinct values once, then sort rows by rank.
    const rank = new Uint32Array(dict.length);
    const order = Array.from(dict.keys()).sort((a, b) => compareCells(value(a), value(b), sort.desc));
    for (let i = 1; i < order.length; i++) {
      rank[order[i]] = rank[order[i - 1]] + (compareCells(value(order[i]), value(order[i - 1]), sort.desc) === 0 ? 0 : 1);
    }
    rows = matches.slice().sort((a, b) => rank[codes[a]] - rank[codes[b]] || a - b);
  }
  const shown = rows.subarray(0, query.limit);
  return {
    columns: columns.map((c) => ({ name: c.name, kind: "raw", numeric: c.type === "number" })),
    rows: Array.from(shown, (r) => columns.map((c) => (c.missing[c.codes[r]] ? null : c.dict[c.codes[r]]))),
    rowNumbers: Array.from(shown, (r) => r + 1),
    total: matches.length,
    matched: matches.length,
    skipped: [],
  };
}

function readSort({ sort }: Query, width: number) {
  if (sort && !(sort.column >= 0 && sort.column < width)) throw new Error("The sort column is not part of this result.");
  return sort;
}

const OP_TEXT: Record<Op, string> = {
  eq: "=",
  neq: "<>",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  between: "BETWEEN",
  outside: "NOT BETWEEN",
  contains: "CONTAINS",
  missing: "IS MISSING",
  present: "IS NOT MISSING",
  misfit: "IS UNREADABLE",
};

/** The query in SQL style, for reading. It is not parsed back. `columns` names the sort column when rows are listed. */
export function queryText({ filters, groupBy, measures, sort, limit }: Query, columns: string[] = []): string {
  const id = (name: string) => (/^[a-z_][a-z0-9_]*$/i.test(name) ? name : `"${name.replaceAll('"', '""')}"`);
  const lit = (text: string) => (Number.isNaN(readNumber(text)) ? `'${text.replaceAll("'", "''")}'` : text.trim());
  const key = groupBy && (groupBy.bucket ? `${groupBy.bucket}(${id(groupBy.column)})` : id(groupBy.column));
  const shown = groupBy && measures.length === 0 ? [{ fn: "count" } as Measure] : measures;
  const outputs = [...(key ? [key] : []), ...shown.map((m) => `${m.fn}(${m.column ? id(m.column) : "*"})`)];
  const sorted = sort && (outputs.length > 0 ? outputs[sort.column] : id(columns[sort.column] ?? ""));
  const where = filters.map((f) => {
    const range = f.value.split(/\s+to\s+/i);
    const value = range.length === 2 && (f.op === "between" || f.op === "outside") ? ` ${lit(range[0])} AND ${lit(range[1])}` : ` ${lit(f.value)}`;
    return `${id(f.column)} ${OP_TEXT[f.op]}${needsValue(f.op) ? value : ""}`;
  });
  return [
    `SELECT ${outputs.join(", ") || "*"}`,
    where.length > 0 && `WHERE ${where.join(" AND ")}`,
    key && `GROUP BY ${key}`,
    sorted && `ORDER BY ${sorted}${sort!.desc ? " DESC" : ""}`,
    (key || outputs.length === 0) && `LIMIT ${limit}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const BUCKETS: unknown[] = ["day", "week", "month"];

/** Checks the shape of a query that came from outside, such as a shared link. `runQuery` checks it against the data. */
export function parseQuery(json: string): Query | null {
  let q: unknown;
  try {
    q = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(q) || !Array.isArray(q.filters) || !Array.isArray(q.measures) || typeof q.limit !== "number") return null;
  const { filters, measures, groupBy, sort, limit } = q;
  const ok =
    filters.length <= 20 &&
    measures.length <= 10 &&
    filters.every((f) => isRecord(f) && typeof f.column === "string" && typeof f.value === "string" && Object.hasOwn(OP_TEXT, String(f.op))) &&
    measures.every((m) => isRecord(m) && (fnsFor("number") as unknown[]).includes(m.fn) && (m.column === undefined ? m.fn === "count" : typeof m.column === "string")) &&
    (groupBy === null || (isRecord(groupBy) && typeof groupBy.column === "string" && (groupBy.bucket === undefined || BUCKETS.includes(groupBy.bucket)))) &&
    (sort === null || (isRecord(sort) && Number.isInteger(sort.column) && typeof sort.desc === "boolean"));
  return ok ? ({ filters, measures, groupBy, sort, limit } as Query) : null;
}
