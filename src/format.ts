import type { Cell, ResultColumn } from "./engine/query";
import type { Figure } from "./engine/statements";
import { formatDate, formatNumber } from "./engine/values";

export const formatCount = (n: number) => n.toLocaleString("en-US");

export function formatCell(cell: Cell, column: ResultColumn): string {
  if (cell === null) return "";
  if (typeof cell === "string") return cell;
  return column.kind === "date" ? formatDate(cell, column.bucket) : formatNumber(cell);
}

const percent = (ratio: number, signed = false) =>
  ratio.toLocaleString("en-US", { style: "percent", maximumSignificantDigits: 3, signDisplay: signed ? "exceptZero" : "auto" });

export function formatFigure({ value, format }: Pick<Figure, "value" | "format">): string {
  if (value === null) return "no value";
  if (format === "share") return percent(value);
  if (format === "change") return percent(value - 1, true);
  if (format === "times") return `${value.toLocaleString("en-US", { maximumSignificantDigits: 3 })} times`;
  return formatNumber(value);
}

export function formatBytes(bytes: number): string {
  const megabytes = bytes / 1024 / 1024;
  return megabytes < 0.1 ? `${(bytes / 1024).toFixed(1)} KB` : `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`;
}

export const formatMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`);
