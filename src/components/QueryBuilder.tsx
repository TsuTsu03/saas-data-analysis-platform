import { useId, type ReactNode } from "react";
import { fnsFor, MAX_LIMIT, measureName, needsValue, opsFor, queryText, type Filter, type Measure, type Op, type Query } from "../engine/query";
import { formatDate, type Bucket } from "../engine/values";
import type { ColumnInfo } from "../worker";
import { Icon } from "./Icon";

const OP_LABELS: Record<Op, string> = {
  eq: "is",
  neq: "is not",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  between: "is between",
  outside: "is outside",
  contains: "contains",
  missing: "is missing",
  present: "has a value",
  misfit: "does not fit its type",
};

/** Starts from a value that exists in the column, so a new filter is valid before anyone types. */
function filterFor({ name, type, stats, top }: ColumnInfo): Filter {
  if (stats && type === "date") return { column: name, op: "gte", value: formatDate(stats.min, "day") };
  if (stats) return { column: name, op: "gte", value: String(stats.median) };
  return top.length > 0 ? { column: name, op: "eq", value: top[0].text } : { column: name, op: "missing", value: "" };
}

const PLACEHOLDER = { number: ["100", "10 to 50"], date: ["2025-11 or 2025-11-28", "2025-01 to 2025-03"] };

type Props = { query: Query; columns: ColumnInfo[]; onChange: (query: Query) => void };

export function QueryBuilder({ query, columns, onChange }: Props) {
  const listId = useId();
  const { filters, groupBy, measures, sort, limit } = query;
  const info = (name: string | undefined) => columns.find((c) => c.name === name);

  /** Positions in the result move when its shape changes, so the sort starts over with a sensible one. */
  const reshape = (change: Partial<Query>) => {
    const next = { ...query, ...change };
    onChange({ ...next, sort: next.groupBy && !next.groupBy.bucket ? { column: 1, desc: true } : null });
  };
  const setFilter = (i: number, filter: Filter) => onChange({ ...query, filters: filters.with(i, filter) });
  const setMeasure = (i: number, measure: Measure) => reshape({ measures: measures.with(i, measure) });

  const shown: Measure[] = groupBy && measures.length === 0 ? [{ fn: "count" }] : measures;
  const outputs = groupBy || shown.length > 0 ? [...(groupBy ? [groupBy.column] : []), ...shown.map(measureName)] : columns.map((c) => c.name);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="space-y-2 sm:space-y-1">
      <Row label="Calculate">
        {measures.map((m, i) => (
          <Item key={i} label={`calculation ${i + 1}`} onRemove={() => reshape({ measures: measures.toSpliced(i, 1) })}>
            <select
              className="field"
              aria-label={`Calculation ${i + 1}`}
              value={m.fn}
              onChange={(e) => setMeasure(i, { fn: e.target.value as Measure["fn"], column: m.column })}
            >
              {(m.column ? fnsFor(info(m.column)?.type ?? "text") : ["count"]).map((fn) => <option key={fn}>{fn}</option>)}
            </select>
            <select
              className="field max-w-44"
              aria-label={`Column for calculation ${i + 1}`}
              value={m.column ?? ""}
              onChange={(e) => {
                const column = e.target.value || undefined;
                const allowed = column ? fnsFor(info(column)!.type) : ["count"];
                setMeasure(i, { fn: allowed.includes(m.fn) && column ? m.fn : column && allowed.includes("sum") ? "sum" : "count", column });
              }}
            >
              <option value="">all rows</option>
              {columns.map((c) => <option key={c.name}>{c.name}</option>)}
            </select>
          </Item>
        ))}
        {measures.length === 0 && !groupBy && <span className="text-muted">Nothing: the result lists matching rows.</span>}
        <AddButton onClick={() => reshape({ measures: [...measures, { fn: "count" }] })} label="Add calculation" />
      </Row>

      <Row label="Group by">
        <select
          className="field max-w-56"
          aria-label="Group by column"
          value={groupBy?.column ?? ""}
          onChange={(e) => {
            const column = info(e.target.value);
            reshape({ groupBy: column ? { column: column.name, ...(column.type === "date" && { bucket: "day" as const }) } : null });
          }}
        >
          <option value="">no grouping</option>
          {columns.map((c) => <option key={c.name}>{c.name}</option>)}
        </select>
        {groupBy?.bucket && (
          <select className="field" aria-label="Date period" value={groupBy.bucket} onChange={(e) => reshape({ groupBy: { ...groupBy, bucket: e.target.value as Bucket } })}>
            <option value="day">by day</option>
            <option value="week">by week, from Monday</option>
            <option value="month">by month</option>
          </select>
        )}
      </Row>

      <Row label="Only where">
        {filters.map((f, i) => {
          const column = info(f.column);
          const type = column?.type;
          const isRange = f.op === "between" || f.op === "outside";
          return (
            <Item key={i} label={`filter ${i + 1}`} onRemove={() => onChange({ ...query, filters: filters.toSpliced(i, 1) })}>
              <select className="field max-w-44" aria-label={`Column for filter ${i + 1}`} value={f.column} onChange={(e) => setFilter(i, filterFor(info(e.target.value)!))}>
                {columns.map((c) => <option key={c.name}>{c.name}</option>)}
              </select>
              <select className="field" aria-label={`Condition for filter ${i + 1}`} value={f.op} onChange={(e) => setFilter(i, { ...f, op: e.target.value as Op })}>
                {opsFor(type ?? "text").map((op) => <option key={op} value={op}>{OP_LABELS[op]}</option>)}
              </select>
              {needsValue(f.op) && (
                <>
                  <input
                    className={`field ${isRange ? "w-56" : "w-36"} max-w-full`}
                    aria-label={`Value for filter ${i + 1}`}
                    value={f.value}
                    list={`${listId}-${i}`}
                    placeholder={type === "number" || type === "date" ? PLACEHOLDER[type][isRange ? 1 : 0] : undefined}
                    onChange={(e) => setFilter(i, { ...f, value: e.target.value })}
                  />
                  <datalist id={`${listId}-${i}`}>
                    {type !== "number" && type !== "date" && column?.top.map((t) => <option key={t.text} value={t.text} />)}
                  </datalist>
                </>
              )}
            </Item>
          );
        })}
        <AddButton
          onClick={() => onChange({ ...query, filters: [...filters, filterFor(columns.find((c) => c.type === "category") ?? columns[0])] })}
          label="Add filter"
        />
      </Row>

      <Row label="Sort by">
        <select
          className="field max-w-56"
          aria-label="Sort by"
          value={sort?.column ?? ""}
          onChange={(e) => onChange({ ...query, sort: e.target.value === "" ? null : { column: Number(e.target.value), desc: sort?.desc ?? true } })}
        >
          <option value="">{groupBy ? "group, in order" : "file order"}</option>
          {outputs.map((name, i) => <option key={i} value={i}>{name}</option>)}
        </select>
        {sort && (
          <select className="field" aria-label="Sort direction" value={String(sort.desc)} onChange={(e) => onChange({ ...query, sort: { ...sort, desc: e.target.value === "true" } })}>
            <option value="true">high to low</option>
            <option value="false">low to high</option>
          </select>
        )}
        <label className="flex items-center gap-2">
          <span className="text-muted">Return at most</span>
          <input
            className="field w-24"
            type="number"
            min={1}
            max={MAX_LIMIT}
            value={Number.isNaN(limit) ? "" : limit}
            onChange={(e) => onChange({ ...query, limit: e.target.valueAsNumber })}
          />
        </label>
      </Row>
      </div>

      <pre className="self-start rounded bg-sunken px-3 py-2 font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap" aria-label="This query in SQL style" tabIndex={0}>
        {queryText(query, columns.map((c) => c.name))}
      </pre>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid gap-x-3 gap-y-1 sm:grid-cols-[5rem_1fr]">
      <span className="content-center text-muted sm:h-10">{label}</span>
      <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function Item({ label, onRemove, children }: { label: string; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="flex max-w-full flex-wrap items-center gap-1 rounded bg-sunken p-1">
      {children}
      <button type="button" className="grid size-8 place-items-center rounded text-muted hover:bg-accent-soft hover:text-ink" aria-label={`Remove ${label}`} onClick={onRemove}>
        <Icon name="cross" />
      </button>
    </div>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="inline-flex min-h-8 items-center gap-1 rounded px-2 font-medium text-accent hover:bg-accent-soft" onClick={onClick}>
      <Icon name="plus" />
      {label}
    </button>
  );
}
