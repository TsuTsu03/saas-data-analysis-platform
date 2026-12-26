import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { ColumnTable } from "./components/ColumnTable";
import { Icon } from "./components/Icon";
import { QueryBuilder } from "./components/QueryBuilder";
import { ResultView } from "./components/ResultView";
import { StatementList, type Trace } from "./components/StatementList";
import { measureName, parseQuery, type Query } from "./engine/query";
import { isFigure, query as makeQuery, type Statement } from "./engine/statements";
import { LIMITS } from "./engine/table";
import { formatBytes, formatCount, formatFigure, formatMs } from "./format";
import { useWorkbench } from "./useWorkbench";
import type { Answer, Dataset, Verdict } from "./worker";

const TABS = ["Insights", "Quality", "Columns"] as const;
const DELIMITERS: Record<string, string> = { ",": "comma", ";": "semicolon", "\t": "tab" };

/** The first thing worth looking at: rows by day, or else the first rows of the file. */
function openingQuery({ columns, isSample }: Dataset): Query {
  const shared = isSample && location.hash.startsWith("#q=") ? readHash() : null;
  const date = columns.find((c) => c.type === "date");
  return shared ?? makeQuery(date ? { groupBy: { column: date.name, bucket: "day" }, measures: [{ fn: "count" }] } : { limit: 100 });
}

function readHash(): Query | null {
  try {
    return parseQuery(decodeURIComponent(location.hash.slice(3)));
  } catch {
    return null; // a link with broken escapes
  }
}

export default function App() {
  const { dataset, loading, error, open, cancel, runQuery, verify, dismissError } = useWorkbench();
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) open(file);
  };

  return (
    <div
      className="flex min-h-dvh flex-col lg:h-dvh"
      onDragOver={(e) => {
        e.preventDefault();
        if (e.dataTransfer.types.includes("Files")) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <header className="border-b border-line bg-panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="mr-auto">
            <h1 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
              <img src="/favicon.svg" alt="" className="size-6" />
              Evidence Workbench
            </h1>
            <p className="text-muted">Every figure shows the query that produced it.</p>
          </div>
          <p className="text-muted">Your file stays in this browser tab. Nothing is uploaded.</p>
          <div className="flex gap-2">
            {dataset && !dataset.isSample && <button type="button" className="btn" onClick={() => open(null)}>Open the sample</button>}
            <button type="button" className="btn btn-primary" onClick={() => picker.current?.click()}>Open a CSV</button>
            <input
              ref={picker}
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
              className="hidden"
              aria-label="CSV file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // so the same file can be opened again
                if (file) open(file);
              }}
            />
          </div>
        </div>
      </header>

      {loading && (
        <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-accent-soft px-4 py-2">
          <span>
            Opening {loading.name}. {loading.step}
            {loading.rows > 0 && `, ${formatCount(loading.rows)} rows`}
          </span>
          {loading.share !== null && <progress aria-label="Share of the file read" value={loading.share} max={1} />}
          <button type="button" className="btn ml-auto" onClick={cancel}>Cancel</button>
        </div>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-4 py-2 text-alarm">
          <span className="max-w-[90ch] font-medium">{error}</span>
          <button type="button" className="btn ml-auto text-ink" onClick={dismissError}>Dismiss</button>
        </div>
      )}
      {dragging && <p className="border-b border-accent bg-accent-soft px-4 py-3 font-medium">Drop the file anywhere to open it.</p>}

      {dataset ? (
        <Workbench key={`${dataset.name}${dataset.readMs}`} dataset={dataset} runQuery={runQuery} verify={verify} />
      ) : (
        <main className="grid grow place-items-center p-8">
          {!loading && (
            <div className="max-w-[60ch]">
              <h2 className="text-base font-semibold">No dataset is open</h2>
              <p className="mt-1 text-muted">Open or drop a CSV file, or look around with a made-up year of shop orders.</p>
              <button type="button" className="btn mt-4" onClick={() => open(null)}>Open the sample</button>
            </div>
          )}
        </main>
      )}

      <footer className="flex flex-wrap gap-x-6 gap-y-1 border-t border-line bg-panel px-4 py-2 text-xs text-muted">
        <span>
          Reads files up to {formatBytes(LIMITS.bytes)}, {formatCount(LIMITS.rows)} rows and {LIMITS.columns} columns.
        </span>
        <span>Dates and periods are in UTC.</span>
        <a className="underline underline-offset-2 hover:text-ink" href="https://github.com/TsuTsu03/saas-data-analysis-platform">Source code</a>
      </footer>
    </div>
  );
}

type WorkbenchProps = { dataset: Dataset } & Pick<ReturnType<typeof useWorkbench>, "runQuery" | "verify">;

function Workbench({ dataset, runQuery, verify }: WorkbenchProps) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Insights");
  const [query, setQuery] = useState(() => openingQuery(dataset));
  const [trace, setTrace] = useState<Trace | null>(null);
  const [answer, setAnswer] = useState<{ query: Query; value: Answer } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [statements, setStatements] = useState(dataset.statements);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const queryHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let current = true;
    runQuery(query).then(
      (value) => {
        if (!current) return;
        setAnswer({ query, value });
        setProblem(null);
      },
      (e: Error) => current && setProblem(e.message),
    );
    // Only sample queries go in the address: one about your own file could hold values from it.
    if (dataset.isSample) history.replaceState(null, "", `#q=${encodeURIComponent(JSON.stringify(query))}`);
    else if (location.hash) history.replaceState(null, "", location.pathname);
    return () => {
      current = false;
    };
  }, [query, runQuery, dataset.isSample]);

  useEffect(() => {
    let current = true;
    verify(statements).then((v) => current && setVerdict(v));
    return () => {
      current = false;
    };
  }, [statements, verify]);

  useEffect(() => {
    const onHash = () => {
      const shared = dataset.isSample ? readHash() : null;
      if (shared) setQuery(shared);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, [dataset.isSample]);

  const edit = (next: Query) => {
    setQuery(next);
    setTrace(null);
  };
  const show = (next: Query, from: Trace | null = null) => {
    setQuery(next);
    setTrace(from);
    // Below the desktop width the query sits under the list, so take the reader to it.
    if (!matchMedia("(min-width: 64rem)").matches) {
      queryHeading.current?.focus({ preventScroll: true });
      queryHeading.current?.scrollIntoView();
    }
  };

  const altered = statements !== dataset.statements;
  const alterOne = () => {
    const copy: Statement[] = structuredClone(dataset.statements);
    const figure = copy.find((s) => s.kind === (tab === "Quality" ? "quality" : "insight"))?.parts.find(isFigure) ?? copy[0]?.parts.find(isFigure);
    if (figure?.value) figure.value *= 1.1;
    setStatements(copy);
  };

  const insights = statements.filter((s) => s.kind === "insight");
  const quality = statements.filter((s) => s.kind === "quality");
  const counts = { Insights: insights.length, Quality: quality.length, Columns: dataset.columns.length };
  const seconds = dataset.readMs / 1000;

  const onTabKey = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length];
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  return (
    <main className="flex min-h-0 grow flex-col">
      <div className="flex flex-wrap gap-x-6 gap-y-1 border-b border-line bg-panel px-4 py-2">
        <h2 className="font-semibold wrap-anywhere">
          {dataset.name}
          {dataset.isSample && <span className="font-normal text-muted"> Synthetic data: a made-up shop with planted problems</span>}
        </h2>
        <p>
          {formatCount(dataset.rows)} rows, {dataset.columns.filter((c) => !c.derived).length} columns, {formatBytes(dataset.bytes)}, split by {DELIMITERS[dataset.delimiter]}
        </p>
        <p className="text-muted">
          On this device: read in {formatMs(dataset.readMs)} ({formatCount(Math.round(dataset.rows / seconds))} rows per second), checked in {formatMs(dataset.checkMs)}
        </p>
      </div>

      <div className="grid min-h-0 grow grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,31rem)_minmax(0,1fr)]">
        <section aria-label="Findings" className="flex min-h-0 flex-col border-line bg-panel lg:border-r">
          <div role="tablist" aria-label="Findings" className="flex border-b border-line px-2" onKeyDown={onTabKey}>
            {TABS.map((name) => (
              <button
                key={name}
                id={`tab-${name}`}
                type="button"
                role="tab"
                aria-selected={tab === name}
                aria-controls="findings"
                tabIndex={tab === name ? 0 : -1}
                className={`-mb-px min-h-11 border-b-2 px-2 font-medium sm:px-3 ${tab === name ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink"}`}
                onClick={() => setTab(name)}
              >
                {name} <span className="font-normal text-muted">{counts[name]}</span>
              </button>
            ))}
          </div>
          <div id="findings" role="tabpanel" aria-labelledby={`tab-${tab}`} className="min-h-0 grow lg:overflow-y-auto">
            {tab === "Columns" ? (
              <ColumnTable columns={dataset.columns} rows={dataset.rows} onQuery={(q) => show(q)} />
            ) : (
              <>
                {statements.length > 0 && <VerdictBar verdict={verdict} altered={altered} onAlter={alterOne} onRestore={() => setStatements(dataset.statements)} />}
                {tab === "Quality" && dataset.notes.length > 0 && (
                  <div className="border-b border-line px-4 py-4">
                    <h3 className="font-semibold">About the file itself</h3>
                    <ul className="mt-1 list-disc space-y-1 pl-4 leading-5">
                      {dataset.notes.map((note) => <li key={note}>{note}</li>)}
                    </ul>
                  </div>
                )}
                <StatementList statements={tab === "Insights" ? insights : quality} mismatches={verdict?.mismatches ?? []} onTrace={(t) => show(t.figure.query, t)} onQuery={(q) => show(q)} />
                {counts[tab] === 0 && (
                  <p className="max-w-[60ch] px-4 py-6 text-muted">
                    {tab === "Insights"
                      ? "None of the rules found anything to report. They need a date column, a column worth adding up, or a category column. You can still query the data."
                      : "No missing values, repeated rows, mixed types, one-value columns or outliers were found."}
                  </p>
                )}
              </>
            )}
          </div>
        </section>

        <section aria-labelledby="query-heading" className="min-h-0 min-w-0 border-t border-line bg-panel lg:overflow-y-auto lg:border-t-0">
          <div className="px-4 py-4">
            <h2 id="query-heading" ref={queryHeading} tabIndex={-1} className="scroll-mt-4 text-base font-semibold">Query</h2>
            {trace && (
              <p key={`${trace.title}${trace.figure.value}${JSON.stringify(query)}`} role="status" className="trace mt-2 rounded bg-accent-soft px-3 py-2 leading-5">
                {trace.figure.over ? (
                  <>
                    “{trace.title}” shows <strong>{formatFigure(trace.figure)}</strong>: {query === trace.figure.over ? "this query is the number it was divided by." : "this query, divided by a second one."}{" "}
                    <button type="button" className="link" onClick={() => setQuery(query === trace.figure.over ? trace.figure.query : trace.figure.over!)}>
                      Show the {query === trace.figure.over ? "first" : "second"} query
                    </button>
                  </>
                ) : trace.actual !== undefined ? (
                  <>
                    “{trace.title}” shows <strong>{formatFigure(trace.figure)}</strong>, but this query gives <strong>{formatFigure({ ...trace.figure, value: trace.actual })}</strong>.
                  </>
                ) : (
                  <>
                    This query produced the <strong>{formatFigure(trace.figure)}</strong> in “{trace.title}”.
                  </>
                )}
              </p>
            )}
            <div className="mt-3">
              <QueryBuilder query={query} columns={dataset.columns} onChange={edit} />
            </div>
            {problem && (
              <p role="alert" className="mt-3 font-medium text-alarm">
                {problem} The result below is from the last query that ran.
              </p>
            )}
          </div>
          {answer && (
            <ResultView
              key={JSON.stringify([answer.query.filters, answer.query.groupBy, answer.query.measures.map(measureName)])}
              query={answer.query}
              answer={answer.value}
              fileName={dataset.name}
              onChange={edit}
            />
          )}
        </section>
      </div>
    </main>
  );
}

type VerdictBarProps = { verdict: Verdict | null; altered: boolean; onAlter: () => void; onRestore: () => void };

function VerdictBar({ verdict, altered, onAlter, onRestore }: VerdictBarProps) {
  const wrong = verdict?.mismatches.length ?? 0;
  return (
    <div className="border-b border-line bg-sunken px-4 py-3">
      <p role="status" className={`flex gap-1.5 font-medium ${wrong ? "text-alarm" : ""}`}>
        {verdict && <span className={`mt-0.5 ${wrong ? "" : "text-accent"}`}><Icon name={wrong ? "cross" : "check"} /></span>}
        {!verdict && "Running every query again to check the figures"}
        {verdict && wrong === 0 && `${verdict.checked} figures on these pages were recomputed from their queries. All match.`}
        {verdict && wrong > 0 && `${wrong} of ${verdict.checked} figures ${wrong === 1 ? "does" : "do"} not match ${wrong === 1 ? "its" : "their"} query.`}
      </p>
      <button type="button" className="link mt-0.5" onClick={altered ? onRestore : onAlter}>
        {altered ? "Put the right figure back" : "Change one figure to test this check"}
      </button>
    </div>
  );
}
