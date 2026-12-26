import type { Cell, QueryResult } from "./query";
import { formatDate, readNumber } from "./values";

/**
 * Spreadsheets run a cell that starts with one of these (or its full-width form) as a formula, so text
 * from a file could act on the reader's machine. A leading apostrophe makes it plain text. Real numbers such as -5.20 stay as they are.
 */
const RISKY = /^\s*[=+\-@＝＋－＠]/;

export function csvCell(value: Cell): string {
  // 15 digits is what a spreadsheet keeps, and it turns 39298.600000000006 back into 39298.6.
  let text = value === null ? "" : typeof value === "number" ? String(Number(value.toPrecision(15))) : value;
  if (typeof value === "string" && RISKY.test(text) && Number.isNaN(readNumber(text))) text = `'${text}`;
  return /[",\r\n;\t]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv({ columns, rows, rowNumbers }: QueryResult): string {
  const header = columns.map((c) => c.name);
  const lines = rows.map((row, i) => {
    const cells = row.map((cell, c) => (columns[c].kind === "date" && typeof cell === "number" ? formatDate(cell, columns[c].bucket) : cell));
    return rowNumbers ? [rowNumbers[i], ...cells] : cells;
  });
  // The BOM tells Excel that the file is UTF-8.
  return "\uFEFF" + [rowNumbers ? ["row", ...header] : header, ...lines].map((line) => line.map(csvCell).join(",") + "\r\n").join("");
}
