import { useState } from "react";
import { toCsv } from "../engine/export";
import type { Query } from "../engine/query";
import { ANOMALY_METHOD } from "../engine/series";
import { formatCell, formatCount, formatMs } from "../format";
import type { Answer } from "../worker";
import { Chart } from "./Chart";
import { Icon } from "./Icon";

const PAGE = 50;

type Props = { query: Query; answer: Answer; fileName: string; onChange: (query: Query) => void };

export function ResultView({ query, answer: { result, marks, ms }, fileName, onChange }: Props) {
  const [page, setPage] = useState(0);
  const { columns, rows, rowNumbers, total, matched, skipped } = result;
  const from = Math.min(page, Math.floor(Math.max(0, rows.length - 1) / PAGE)) * PAGE;
  const what = rowNumbers ? "rows" : query.groupBy ? "groups" : "row of totals";
  const isChart = query.groupBy !== null && rows.length > 0;
  const left = skipped.flatMap((n, i) => (n > 0 ? [`${formatCount(n)} from ${columns[i + (query.groupBy ? 1 : 0)].name}`] : []));

  const save = () => {
    const url = URL.createObjectURL(new Blob([toCsv(result)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${fileName.replace(/\.[^.]*$/, "")}-result.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section aria-label="Result" className="border-t border-line">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <p role="status" className="max-w-[60ch] leading-5">
          <span className="font-semibold">
            {formatCount(rows.length)} {what}
          </span>
          {rows.length < total && ` of ${formatCount(total)}`}
          {!rowNumbers && ` from ${formatCount(matched)} matching rows`}, in {formatMs(ms)}.{left.length > 0 && <span className="text-muted"> Left out for having no usable value: {left.join(", ")}.</span>}
        </p>
        <button type="button" className="btn" onClick={save} disabled={rows.length === 0}>
          Export CSV
        </button>
      </div>

      {rows.length === 0 && <p className="px-4 py-8 text-muted">No rows pass these filters. Remove one or widen its value.</p>}
      {isChart && <Chart result={result} marks={marks} />}
      {marks.length > 0 && (
        <details className="px-4 pt-1 text-muted">
          <summary className="min-h-6 w-fit content-center hover:text-ink">How periods are marked</summary>
          <p className="max-w-[68ch] leading-5">{ANOMALY_METHOD}</p>
        </details>
      )}

      {rows.length > 0 && (
        <div className="mt-4 overflow-x-auto border-t border-line" tabIndex={0} role="region" aria-label="Result table">
          <table className={`text-left ${columns.length > 3 ? "w-full" : "min-w-[min(100%,24rem)]"}`}>
            <thead>
              <tr>
                {rowNumbers && <th scope="col" className="cell text-right font-medium text-muted">Row</th>}
                {columns.map((c, i) => {
                  const sorted = query.sort?.column === i ? query.sort : null;
                  return (
                    <th key={i} scope="col" className={`cell ${c.numeric ? "text-right" : ""}`} aria-sort={sorted ? (sorted.desc ? "descending" : "ascending") : undefined}>
                      <button type="button" className="inline-flex min-h-6 items-center gap-1 font-semibold hover:text-accent" onClick={() => onChange({ ...query, sort: { column: i, desc: sorted ? !sorted.desc : c.numeric } })}>
                        {c.name}
                        {sorted && <Icon name={sorted.desc ? "down" : "up"} />}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.slice(from, from + PAGE).map((row, r) => (
                <tr key={from + r} className="hover:bg-sunken">
                  {rowNumbers && <td className="cell text-right text-muted">{formatCount(rowNumbers[from + r])}</td>}
                  {row.map((cell, c) => (
                    <td key={c} title={typeof cell === "string" && cell.length > 36 ? cell : undefined} className={`cell max-w-72 truncate ${columns[c].numeric ? "text-right" : ""}`}>
                      {cell === null ? <span className="text-muted">{c === 0 && query.groupBy ? "missing or unreadable" : "no value"}</span> : formatCell(cell, columns[c])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > PAGE && (
        <nav aria-label="Result pages" className="flex flex-wrap items-center gap-3 px-4 py-3">
          <button type="button" className="btn" disabled={from === 0} onClick={() => setPage(from / PAGE - 1)}>Previous</button>
          <span>
            {formatCount(from + 1)} to {formatCount(Math.min(from + PAGE, rows.length))} of {formatCount(rows.length)}
          </span>
          <button type="button" className="btn" disabled={from + PAGE >= rows.length} onClick={() => setPage(from / PAGE + 1)}>Next</button>
        </nav>
      )}
    </section>
  );
}
