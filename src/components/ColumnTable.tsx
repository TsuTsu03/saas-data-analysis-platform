import type { Query } from "../engine/query";
import { query } from "../engine/statements";
import { formatDate, formatNumber } from "../engine/values";
import { formatCount } from "../format";
import type { ColumnInfo } from "../worker";

/** The query that gives back the figures shown for a column. */
function profileQuery({ name, type }: ColumnInfo): Query {
  const measure = (...fns: ("count" | "min" | "median" | "mean" | "max")[]) => query({ measures: fns.map((fn) => ({ fn, column: name })) });
  if (type === "number") return measure("count", "min", "median", "mean", "max");
  if (type === "date") return measure("count", "min", "max");
  return query({ groupBy: { column: name }, measures: [{ fn: "count" }], sort: { column: 1, desc: true } });
}

function summary({ type, stats, top }: ColumnInfo): string {
  if (stats && type === "date") return `${formatDate(stats.min)} to ${formatDate(stats.max)}`;
  if (stats) return `${formatNumber(stats.min)} to ${formatNumber(stats.max)}, median ${formatNumber(stats.median)}`;
  if (top.length === 0) return "No values";
  if (top[0].count === 1) return `For example ${top[0].text}`;
  return top.slice(0, 3).map((t) => `${t.text} (${formatCount(t.count)})`).join(", ");
}

const share = (part: number, whole: number) => {
  if (part === 0 || whole === 0) return "0%";
  const percent = (part / whole) * 100;
  return percent < 0.1 ? "<0.1%" : `${percent.toFixed(1)}%`;
};

export function ColumnTable({ columns, rows, onQuery }: { columns: ColumnInfo[]; rows: number; onQuery: (query: Query) => void }) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Column profiles">
      <table className="w-full text-left">
        <thead className="text-xs text-muted">
          <tr>
            <th scope="col" className="cell font-medium">Column</th>
            <th scope="col" className="cell text-right font-medium">Missing</th>
            <th scope="col" className="cell text-right font-medium">Did not fit</th>
            <th scope="col" className="cell text-right font-medium">Distinct</th>
          </tr>
        </thead>
        <tbody>
          {columns.map((c) => (
            <tr key={c.name} className="align-top">
              <th scope="row" className="cell w-full max-w-0 min-w-36 font-normal whitespace-normal">
                <button type="button" className="link text-left break-all" onClick={() => onQuery(profileQuery(c))}>{c.name}</button>
                <span className="block text-xs text-muted">
                  {c.type}
                  {c.format && c.type !== "boolean" && `, read as ${c.format}`}
                  {c.derived && ", added by the workbench"}
                </span>
                <span className="block truncate text-xs" title={summary(c)}>{summary(c)}</span>
              </th>
              <td className="cell text-right">{share(rows - c.present, rows)}</td>
              <td className="cell text-right">{c.format ? share(c.misfits, c.present) : <span className="text-muted">n/a</span>}</td>
              <td className="cell text-right">{formatCount(c.distinct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
