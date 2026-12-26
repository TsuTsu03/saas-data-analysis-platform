import { MAX_LIMIT, runQuery, type Filter, type Measure, type Query } from "./query";
import { ANOMALY_METHOD, anomaliesByDate, findShift, SHIFT_METHOD } from "./series";
import { makeColumn, uniqueName, type Column, type Table } from "./table";
import { DAY, formatDate, nextBucket, bucketStart } from "./values";

/**
 * A number shown in a sentence, with the query that produced it. When `over` is set the number is the
 * first query divided by the second. Nothing else may put a digit in a statement.
 */
export type Figure = { value: number | null; query: Query; over?: Query; format: "number" | "share" | "times" | "change" };
/** A name or date taken from the data. */
export type Label = { label: string };
export type Part = string | Label | Figure;
export type Statement = {
  id: string;
  kind: "insight" | "quality";
  title: string;
  parts: Part[];
  method: string;
  /** A wider query that shows the figure in context. */
  view: { label: string; query: Query };
  /** The first few row numbers the statement is about. */
  firstRows?: number[];
};

export const isFigure = (part: Part): part is Figure => typeof part === "object" && "query" in part;

export const query = (q: Partial<Query>): Query => ({ filters: [], groupBy: null, measures: [], sort: null, limit: q.groupBy ? MAX_LIMIT : 1000, ...q });

const COUNT: Measure[] = [{ fn: "count" }];
const SCAN_COLUMNS = 12;

function evaluate(table: Table, { query, over }: Pick<Figure, "query" | "over">): number | null {
  const cell = (q: Query) => runQuery(table, q).rows[0]?.at(-1) ?? null;
  const value = cell(query) as number | null;
  if (!over || value === null) return value;
  const base = cell(over) as number | null;
  return base ? value / base : null;
}

export type Mismatch = { id: string; part: number; shown: number | null; actual: number | null };

/** Runs every query behind the statements again and compares each number exactly. */
export function verifyStatements(table: Table, statements: Statement[]): { checked: number; mismatches: Mismatch[] } {
  const mismatches: Mismatch[] = [];
  let checked = 0;
  for (const { id, parts } of statements) {
    for (const [part, figure] of parts.entries()) {
      if (!isFigure(figure)) continue;
      checked++;
      const actual = evaluate(table, figure);
      if (actual !== figure.value) mismatches.push({ id, part, shown: figure.value, actual });
    }
  }
  return { checked, mismatches };
}

/**
 * Flags rows that repeat an earlier row cell for cell. Equal texts share a code within a column,
 * so rows are hashed and compared as integers; the full comparison rules out hash collisions.
 */
export function findDuplicates({ columns, rowCount }: Table): Uint8Array {
  const codes = columns.map((c) => c.codes);
  const size = 2 ** Math.ceil(Math.log2(rowCount * 2 + 1));
  const slots = new Int32Array(size).fill(-1);
  const repeated = new Uint8Array(rowCount);
  for (let r = 0; r < rowCount; r++) {
    let hash = 0x811c9dc5;
    for (const column of codes) hash = Math.imul(hash ^ column[r], 0x01000193) ^ (hash >>> 15);
    let slot = (hash ^ (hash >>> 13)) & (size - 1);
    while (slots[slot] >= 0 && !codes.every((column) => column[slots[slot]] === column[r])) slot = (slot + 1) & (size - 1);
    if (slots[slot] >= 0) repeated[r] = 1;
    else slots[slot] = r;
  }
  return repeated;
}

/** Duplicates and misshapen rows become ordinary columns, so the same query engine can count and list them. */
export function addRowChecks(table: Table, ragged: Map<number, string>) {
  const add = (name: string, codes: Uint32Array, dict: string[]) => {
    table.columns.push(makeColumn(uniqueName(name, table.columns.map((c) => c.name)), codes, dict, true));
  };
  const repeated = findDuplicates(table);
  if (ragged.size > 0) {
    const index = new Map([["as expected", 0]]);
    const codes = new Uint32Array(table.rowCount);
    for (const [row, problem] of ragged) {
      if (!index.has(problem)) index.set(problem, index.size);
      codes[row] = index.get(problem)!;
    }
    add("(cell count)", codes, [...index.keys()]);
  }
  if (repeated.includes(1)) add("(repeats an earlier row)", Uint32Array.from(repeated), ["no", "yes"]);
}

export function buildStatements(table: Table): Statement[] {
  const fig = (q: Query, format: Figure["format"] = "number", over?: Query): Figure => ({ value: evaluate(table, { query: q, over }), query: q, over, format });
  const say = (text: TemplateStringsArray, ...parts: Part[]): Part[] =>
    text.flatMap((piece, i) => [piece, ...parts.slice(i, i + 1)]).filter((part) => part !== "");
  const name = (label: string): Label => ({ label });
  const plural = ({ value }: Figure, one: string, many: string) => (value === 1 ? one : many);
  const count = (...filters: Filter[]) => query({ filters, measures: COUNT });
  const firstRows = (...filters: Filter[]) => runQuery(table, query({ filters, limit: 5 })).rowNumbers!;

  const own = table.columns.filter((c) => !c.derived);
  const all = count();
  const statements: Statement[] = [];

  const reliable = (c: Column) => c.present > 0 && c.misfits * 10 < c.present;
  const numbers = own.filter((c) => c.type === "number" && reliable(c));
  // The number worth adding up. A unit price or a rate has a meaningless sum, so those are never picked.
  const measure = [/amount|total|revenue|sales/i, /value|cost|spend/i, /^(?!.*(unit|price|rate|percent|average|age|year|lat|lon|score)).+/i]
    .map((pattern) => numbers.find((c) => pattern.test(c.name)))
    .find(Boolean);
  const date = own.find((c) => c.type === "date" && reliable(c));
  const constant = (c: Column) => c.present > 1 && c.top[0].count >= c.present * 0.999;
  const groups = own.filter((c) => c.type === "category" && !constant(c) && c.distinct <= 50);

  /* Quality */

  const quality = (id: string, title: string, parts: Part[], method: string, ...filters: Filter[]) =>
    statements.push({ id, kind: "quality", title, parts, method, firstRows: firstRows(...filters), view: { label: "List these rows", query: query({ filters }) } });

  for (const check of table.columns.filter((c) => c.derived)) {
    const isRepeat = check.dict[1] === "yes";
    const filter: Filter = isRepeat ? { column: check.name, op: "eq", value: "yes" } : { column: check.name, op: "neq", value: check.dict[0] };
    const n = fig(count(filter));
    if (isRepeat) {
      const extra = measure && say` ${plural(n, "It adds", "They add")} ${fig(query({ filters: [filter], measures: [{ fn: "sum", column: measure.name }] }))} to the sum of ${name(measure.name)}.`;
      quality("duplicates", "Repeated rows", [...say`${n} ${plural(n, "row is an exact copy", "rows are exact copies")} of an earlier row.`, ...(extra ?? [])], "Two rows match when the text of every cell is identical. The first one is kept as the original; nothing is removed.", filter);
    } else {
      quality("cells", "Wrong number of cells", say`${n} ${plural(n, "row has", "rows have")} more or fewer cells than the header, so values may sit in the wrong column.`, "Short rows are filled with missing values. Extra cells are kept in the added column named “(cell count)”.", filter);
    }
  }

  for (const column of own) {
    const id = column.name;
    const label = name(id);
    const by = (fn: Measure["fn"]) => query({ measures: [{ fn, column: id }] });
    if (column.present < table.rowCount) {
      const filter: Filter = { column: id, op: "missing", value: "" };
      const n = fig(count(filter));
      quality(`missing:${id}`, "Missing values", say`${label} is empty in ${n} ${plural(n, "row", "rows")}, ${fig(count(filter), "share", all)} of the file.`, "Blank cells, null, n/a and nan count as missing. NA does not, because it is also a country and region code.", filter);
    }
    if (column.misfits > 0) {
      const filter: Filter = { column: id, op: "misfit", value: "" };
      const n = fig(count(filter));
      quality(`mixed:${id}`, "Mixed types", say`${label} reads as a ${column.type} column, but ${n} ${plural(n, "value does", "values do")} not fit and ${plural(n, "is", "are")} left out of any calculation.`, "A column gets the type that fits more than half of its values. The rest are reported here.", filter);
    }
    if (constant(column)) {
      const filter: Filter = { column: id, op: "eq", value: column.top[0].text };
      quality(`constant:${id}`, "Nearly one value", say`${label} is ${name(column.top[0].text)} in ${fig(count(filter))} of the ${fig(by("count"))} rows that have a value, so it cannot explain any difference.`, "Reported when one value covers at least 99.9% of a column.", filter);
    }
    const usual = column.type === "number" ? column.stats?.usual : null;
    if (usual && (column.stats!.min < usual.low || column.stats!.max > usual.high)) {
      const filter: Filter = { column: id, op: "outside", value: `${usual.low} to ${usual.high}` };
      const n = fig(count(filter));
      const extreme = column.stats!.max > usual.high ? say` The largest is ${fig(by("max"))}, against a median of ${fig(by("median"))}.` : say` The smallest is ${fig(by("min"))}, against a median of ${fig(by("median"))}.`;
      quality(`outliers:${id}`, "Outliers", [...say`${label} has ${n} ${plural(n, "value", "values")} far from the rest.`, ...extreme], "Modified z-score above 3.5, using the median absolute deviation. One extreme value cannot widen the range and hide the others. On a skewed column some of these will be genuine.", filter);
    }
  }
  const order = ["cells", "duplicates", "mixed", "outliers", "missing", "constant"];
  const rank = (s: Statement) => order.indexOf(s.id.split(":")[0]);
  const size = (s: Statement) => s.parts.find(isFigure)!.value ?? 0;
  statements.sort((a, b) => rank(a) - rank(b) || size(b) - size(a));

  /* Insights */

  const insight = (id: string, title: string, parts: Part[], method: string, view: Statement["view"]) => statements.push({ id, kind: "insight", title, parts, method, view });

  if (date) {
    const on = (day: number): Filter => ({ column: date.name, op: "eq", value: formatDate(day, "day") });
    const weekday = (day: number) => name(`${new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(day)} ${formatDate(day, "day")}`);
    const byDay = (m: Measure) => query({ groupBy: { column: date.name, bucket: "day" }, measures: [m] });
    const series = (m: Measure) => runQuery(table, byDay(m)).rows.filter((r): r is [number, number | null] => r[0] !== null);

    const subject = (m: Measure): Part[] => (m.column ? say`sum of ${name(m.column)}` : ["number of rows"]);

    // With about one row per day the count says nothing, so follow the main measure instead.
    const days = series({ fn: "count" });
    const busy = table.rowCount / days.filter((r) => r[1]).length >= 3;
    const main: Measure = busy || !measure ? { fn: "count" } : { fn: "sum", column: measure.name };
    const daily = busy ? days : series(main);
    const values = daily.map((r) => r[1] ?? 0);
    const found = anomaliesByDate(byDay(main), runQuery(table, byDay(main)));
    const odd = new Set(found.map((a) => daily.findIndex((r) => r[0] === a.key)));
    for (const { key, score } of found.slice(0, 3)) {
      const index = daily.findIndex((r) => r[0] === key);
      const other = [-7, 7, -14, 14].map((step) => index + step).find((i) => values[i] > 0 && !odd.has(i));
      if (other === undefined) continue;
      const [day, usual] = [daily[index][0], daily[other][0]];
      const total = (d: number, ...more: Filter[]) => query({ filters: [on(d), ...more], measures: [main] });
      const against = score > 0 ? say`${fig(total(day), "times", total(usual))} the ` : say`${fig(total(day), "share", total(usual))} of the `;
      const parts = [...say`On ${weekday(day)} the `, ...subject(main), ...say` was ${fig(total(day))}, `, ...against, ...say`${fig(total(usual))} on ${weekday(usual)}.`];

      // Which single category explains most of the difference?
      const gap = values[index] - values[other];
      let driver: { filter: Filter; change: number } | null = null;
      for (const column of busy ? groups : []) {
        const read = (d: number) => new Map(runQuery(table, { ...total(d), groupBy: { column: column.name } }).rows.map((r) => [r[0], Number(r[1])]));
        const [now, then] = [read(day), read(usual)];
        for (const [key, value] of now) {
          const change = (value - (then.get(key) ?? 0)) / gap;
          const typical = (then.get(key) ?? 0) / values[other];
          if (key !== null && change > typical * 1.5 && change > (driver?.change ?? 0.6)) driver = { filter: { column: column.name, op: "eq", value: String(key) }, change };
        }
      }
      if (driver && score > 0) {
        parts.push(...say` Most of the rise is where ${name(driver.filter.column)} is ${name(driver.filter.value)}: ${fig(total(day, driver.filter))}, up from ${fig(total(usual, driver.filter))}.`);
      }
      insight(`anomaly:${formatDate(day, "day")}`, score > 0 ? "Unusual rise" : "Unusual drop", parts, ANOMALY_METHOD, {
        label: "See it by day",
        query: byDay(main),
      });
    }

    for (const column of numbers.slice(0, SCAN_COLUMNS)) {
      const mean: Measure = { fn: "mean", column: column.name };
      const points = series(mean).filter((r): r is [number, number] => r[1] !== null);
      const split = findShift(points.map((r) => r[1]));
      if (split === null) continue;
      const side = (op: Filter["op"]) => query({ filters: [{ ...on(points[split][0]), op }], measures: [mean] });
      insight(`shift:${column.name}`, "Lasting change", say`From ${weekday(points[split][0])} on, ${name(column.name)} averages ${fig(side("gte"))}. Before that it averaged ${fig(side("lt"))}.`, SHIFT_METHOD, {
        label: "See it by week",
        query: query({ groupBy: { column: date.name, bucket: "week" }, measures: [mean] }),
      });
    }

    // The last two months that the data covers from first day to last.
    const { min, max } = date.stats!;
    const last = nextBucket(bucketStart(max, "month"), "month") - max <= DAY ? bucketStart(max, "month") : bucketStart(bucketStart(max, "month") - DAY, "month");
    const previous = bucketStart(last - DAY, "month");
    if (min - previous < DAY) {
      const monthly: Measure = measure ? { fn: "sum", column: measure.name } : { fn: "count" };
      const total = (month: number) => query({ filters: [{ column: date.name, op: "eq", value: formatDate(month, "month") }], measures: [monthly] });
      const change = fig(total(last), "change", total(previous));
      if (change.value !== null) {
        insight("month", "Latest full month", [...say`In ${name(formatDate(last, "month"))} the `, ...subject(monthly), ...say` was ${fig(total(last))}, a change of ${change} from ${fig(total(previous))} in ${name(formatDate(previous, "month"))}.`], "The last two calendar months that the data covers from the first day to the last.", {
          label: "See it by month",
          query: query({ groupBy: { column: date.name, bucket: "month" }, measures: [monthly] }),
        });
      }
    }
  }

  // A gap that sits mostly in one group usually has one cause.
  for (const column of own.filter((c) => c.present < table.rowCount && table.rowCount - c.present >= 20).slice(0, SCAN_COLUMNS)) {
    const gap: Filter = { column: column.name, op: "missing", value: "" };
    let worst: { filter: Filter; lift: number } | null = null;
    for (const group of groups) {
      if (group === column) continue;
      const by = (filters: Filter[]) => runQuery(table, query({ filters, groupBy: { column: group.name }, measures: COUNT, sort: { column: 1, desc: true } })).rows;
      const [key, n] = by([gap])[0];
      const size = by([]).find((r) => r[0] === key)![1];
      const share = Number(n) / (table.rowCount - column.present);
      const lift = share / (Number(size) / table.rowCount);
      if (key !== null && share >= 0.5 && lift > (worst?.lift ?? 2)) worst = { filter: { column: group.name, op: "eq", value: String(key) }, lift };
    }
    if (!worst) continue;
    const { filter } = worst;
    insight(`gap:${column.name}`, "Missing values with one source", say`${fig(count(gap, filter), "share", count(gap))} of the rows without ${name(column.name)} have ${name(filter.column)} set to ${name(filter.value)}, which makes up only ${fig(count(filter), "share", all)} of all rows.`, "Reported when one group holds at least half of the missing values and more than twice its share of all rows.", {
      label: `See it by ${filter.column}`,
      query: query({ filters: [gap], groupBy: { column: filter.column }, measures: COUNT, sort: { column: 1, desc: true } }),
    });
  }

  if (measure && measure.stats!.min >= 0 && measure.stats!.max > 0 && groups.length > 0) {
    const sum: Measure[] = [{ fn: "sum", column: measure.name }];
    const total = query({ measures: sum });
    let lead: { group: Column; view: Query; key: string; score: number } | null = null;
    for (const group of groups) {
      const view = query({ groupBy: { column: group.name }, measures: sum, sort: { column: 1, desc: true } });
      const top = runQuery(table, view).rows.find((r) => r[0] !== null && r[1] !== null);
      const score = top ? Number(top[1]) * group.distinct : 0;
      if (score > (lead?.score ?? 0)) lead = { group, view, key: String(top![0]), score };
    }
    if (lead && lead.score >= 1.25 * evaluate(table, { query: total })!) {
      const { group, view, key } = lead;
      const part = query({ filters: [{ column: group.name, op: "eq", value: key }], measures: sum });
      const largest = fig({ ...part, measures: [{ fn: "max", column: measure.name }] });
      const single = largest.value! * 2 > lead.score / group.distinct ? say` One value of ${largest} makes up most of it.` : [];
      insight("largest", "Largest group", [...say`${name(group.name)} ${name(key)} accounts for ${fig(part, "share", total)} of the sum of ${name(measure.name)}: ${fig(part)} of ${fig(total)}.`, ...single], "Of all category columns, the one whose largest group is furthest above an even split, if that is by a quarter or more.", { label: `See it by ${group.name}`, query: view });
    }
  }
  return statements;
}
