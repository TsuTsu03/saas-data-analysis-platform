import type { Query } from "../engine/query";
import { isFigure, type Figure, type Mismatch, type Statement } from "../engine/statements";
import { formatCount, formatFigure } from "../format";

/** `actual` is set when the figure shown does not match its query. */
export type Trace = { title: string; figure: Figure; actual?: number | null };

type Props = {
  statements: Statement[];
  mismatches: Mismatch[];
  onTrace: (trace: Trace) => void;
  onQuery: (query: Query) => void;
};

export function StatementList({ statements, mismatches, onTrace, onQuery }: Props) {
  return (
    <ul className="divide-y divide-line">
      {statements.map((s) => {
        const first = s.parts.find(isFigure);
        const wrongAt = (part: number) => mismatches.find((m) => m.id === s.id && m.part === part);
        const trace = (figure: Figure, part: number) => onTrace({ title: s.title, figure, actual: wrongAt(part)?.actual });
        return (
          <li key={s.id} className="px-4 py-4">
            <h3 className="font-semibold">{s.title}</h3>
            <p className="mt-1 max-w-[68ch] leading-6">
              {s.parts.map((part, i) => {
                if (typeof part === "string") return part;
                if (!isFigure(part)) return <span key={i} className="font-medium">{part.label}</span>;
                const wrong = wrongAt(i);
                const text = formatFigure(part);
                return (
                  <span key={i}>
                    <button
                      type="button"
                      className={`rounded-xs font-semibold underline decoration-1 underline-offset-3 hover:bg-accent-soft ${wrong ? "text-alarm decoration-wavy" : "text-accent"}`}
                      title="Show the query behind this figure"
                      aria-label={`${text}, show its query`}
                      onClick={() => trace(part, i)}
                    >
                      {text}
                    </button>
                    {wrong && <span className="font-medium text-alarm"> (does not match: the query gives {formatFigure({ ...part, value: wrong.actual })})</span>}
                  </span>
                );
              })}
            </p>
            {s.firstRows && s.firstRows.length > 0 && (
              <p className="mt-1 text-muted">
                {s.firstRows.length === 1 ? "Row " : "First rows: "}
                {s.firstRows.map(formatCount).join("; ")}
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {first && (
                <button type="button" className="link" onClick={() => trace(first, s.parts.indexOf(first))}>
                  Show the query
                </button>
              )}
              <button type="button" className="link" onClick={() => onQuery(s.view.query)}>
                {s.view.label}
              </button>
            </div>
            <details className="mt-1 text-muted">
              <summary className="min-h-6 w-fit content-center hover:text-ink">How this is decided</summary>
              <p className="max-w-[68ch] pb-1 leading-5">{s.method}</p>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
