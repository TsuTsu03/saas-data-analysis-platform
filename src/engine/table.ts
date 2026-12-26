import { medianOfSorted, usualRange } from "./stats";
import { isMissing, READERS, type TypedKind } from "./values";

export const LIMITS = { bytes: 100 * 1024 * 1024, rows: 1_000_000, columns: 100 };

export type ColumnType = TypedKind | "category" | "text" | "id";

/**
 * Every column is dictionary-encoded: `codes` holds one small integer per row that points into the
 * distinct texts in `dict`. Work that depends only on the value (reading a number, testing a filter,
 * finding a group) runs once per distinct text, and the row loops touch typed arrays only.
 */
export type Column = {
  name: string;
  type: ColumnType;
  /** How numbers, dates and booleans were read, for example "DD/MM/YYYY". */
  format: string | null;
  /** True when every date fits both MM/DD and DD/MM. */
  ambiguous: boolean;
  /** Added by the workbench, not in the file. */
  derived: boolean;
  codes: Uint32Array;
  dict: string[];
  /** Per distinct text: 1 when it stands for "no value". */
  missing: Uint8Array;
  /** Per distinct text: its number, epoch milliseconds, or 0/1. NaN when missing or not readable. */
  nums: Float64Array | null;
  present: number;
  misfits: number;
  distinct: number;
  stats: { min: number; median: number; max: number; usual: { low: number; high: number } | null } | null;
  /** Up to five most frequent texts. */
  top: { text: string; count: number }[];
};

export type Table = { columns: Column[]; rowCount: number };

export function uniqueName(name: string, taken: string[]): string {
  let result = name;
  for (let n = 2; taken.includes(result); n++) result = `${name} (${n})`;
  return result;
}

export function makeColumn(name: string, codes: Uint32Array, dict: string[], derived = false): Column {
  const counts = new Uint32Array(dict.length);
  for (let r = 0; r < codes.length; r++) counts[codes[r]]++;

  const missing = Uint8Array.from(dict, (text) => (isMissing(text) ? 1 : 0));
  let present = 0;
  let distinct = 0;
  for (let c = 0; c < dict.length; c++) {
    if (missing[c]) continue;
    present += counts[c];
    distinct++;
  }

  const fits = READERS.map((reader) => {
    const nums = new Float64Array(dict.length).fill(NaN);
    let misfits = 0;
    for (let c = 0; c < dict.length && misfits * 2 <= present; c++) {
      if (missing[c]) continue;
      nums[c] = reader.read(dict[c]);
      if (Number.isNaN(nums[c])) misfits += counts[c];
    }
    return { ...reader, nums, misfits };
  });
  // A type needs more than half of the values. The ones that do not fit are reported, never hidden.
  const best = fits.reduce((a, b) => (b.misfits < a.misfits ? b : a));
  const typed = present > 0 && best.misfits * 2 < present ? best : null;
  const [, , , monthFirst, dayFirst] = fits;

  const unique = present >= 20 && distinct >= present * 0.95;
  const namedId = /(^|[^a-z])(id|uuid|guid|key)$/i.test(name) || /[a-z](Id|ID)$/.test(name);
  const isId =
    typed?.type !== "date" &&
    typed?.type !== "boolean" &&
    (namedId || (!typed && unique && dict.every((text) => !/\s/.test(text.trim()))));

  const top: number[] = [];
  for (let c = 0; c < dict.length; c++) {
    if (missing[c] || (top.length === 5 && counts[c] <= counts[top[4]])) continue;
    top.push(c);
    top.sort((a, b) => counts[b] - counts[a] || a - b);
    top.length = Math.min(top.length, 5);
  }

  const column: Column = {
    name,
    type: "text",
    format: null,
    ambiguous: false,
    derived,
    codes,
    dict,
    missing,
    nums: null,
    present,
    misfits: 0,
    distinct,
    stats: null,
    top: top.map((c) => ({ text: dict[c], count: counts[c] })),
  };
  if (isId) return { ...column, type: "id" };
  if (!typed) return { ...column, type: distinct > 0 && distinct <= 100 && distinct * 2 <= present ? "category" : "text" };

  Object.assign(column, {
    type: typed.type,
    format: typed.format,
    ambiguous: typed === monthFirst && dayFirst.misfits === monthFirst.misfits,
    nums: typed.nums,
    misfits: typed.misfits,
  });
  if (typed.type !== "boolean") {
    const sorted = usableValues(column).sort();
    column.stats = {
      min: sorted[0],
      median: medianOfSorted(sorted),
      max: sorted[sorted.length - 1],
      usual: typed.type === "number" ? usualRange(sorted) : null,
    };
  }
  return column;
}

/** The readable values of a typed column in row order, without missing values and misfits. */
export function usableValues({ codes, nums }: Column): Float64Array {
  const out = new Float64Array(codes.length);
  let n = 0;
  for (let r = 0; r < codes.length; r++) {
    const value = nums![codes[r]];
    if (!Number.isNaN(value)) out[n++] = value;
  }
  return out.subarray(0, n);
}

/** Collects records from the CSV reader into dictionary-encoded columns. */
export class TableBuilder {
  rows = 0;
  blankLines = 0;
  /** Rows whose cell count differs from the header, with what was wrong. */
  ragged = new Map<number, string>();

  private names: string[] = [];
  private index: Map<string, number>[] = [];
  private dicts: string[][] = [];
  private codes: Uint32Array[] = [];
  private capacity = 1024;

  add = (cells: string[]) => {
    const width = this.names.length;
    if (cells.length === 1 && cells[0] === "" && width !== 1) {
      this.blankLines++;
      return;
    }
    if (width === 0) return this.addHeader(cells);
    if (this.rows === LIMITS.rows) {
      throw new Error(`This file has more than ${LIMITS.rows.toLocaleString("en-US")} rows, which is the limit. Split it or export a shorter period.`);
    }
    if (this.rows === this.capacity) {
      this.capacity *= 2;
      this.codes = this.codes.map((old) => {
        const grown = new Uint32Array(this.capacity);
        grown.set(old);
        return grown;
      });
    }
    if (cells.length !== width) this.ragged.set(this.rows, describeWidth(cells, width));
    for (let c = 0; c < width; c++) {
      const text = cells[c] ?? "";
      let code = this.index[c].get(text);
      if (code === undefined) {
        code = this.dicts[c].length;
        this.dicts[c].push(text);
        this.index[c].set(text, code);
      }
      this.codes[c][this.rows] = code;
    }
    this.rows++;
  };

  finish(onColumn: (done: number, total: number) => void = () => {}): Table {
    if (this.names.length === 0) throw new Error("This file is empty.");
    if (this.rows === 0) throw new Error("This file has a header row but no data rows.");
    this.index = [];
    const columns = this.names.map((name, c) => {
      const column = makeColumn(name, this.codes[c].slice(0, this.rows), this.dicts[c]);
      onColumn(c + 1, this.names.length);
      return column;
    });
    return { columns, rowCount: this.rows };
  }

  private addHeader(cells: string[]) {
    if (cells.length > LIMITS.columns) {
      throw new Error(`This file has ${cells.length.toLocaleString("en-US")} columns. The limit is ${LIMITS.columns}.`);
    }
    for (const [c, cell] of cells.entries()) this.names.push(uniqueName(cell.trim() || `Column ${c + 1}`, this.names));
    this.index = cells.map(() => new Map());
    this.dicts = cells.map(() => []);
    this.codes = cells.map(() => new Uint32Array(this.capacity));
  }
}

function describeWidth(cells: string[], width: number): string {
  const gap = Math.abs(cells.length - width);
  const noun = gap === 1 ? "cell" : "cells";
  if (cells.length < width) return `${gap} ${noun} short`;
  return `${gap} ${noun} extra: ${cells.slice(width).join(", ").slice(0, 200)}`;
}
