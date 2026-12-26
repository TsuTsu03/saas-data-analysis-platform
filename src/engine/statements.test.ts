import { describe, expect, test } from "vitest";
import { loadCsv } from "./dataset";
import { runQuery } from "./query";
import { PLANTED, sampleCsv } from "./sample";
import { anomaliesByDate } from "./series";
import { buildStatements, isFigure, query, verifyStatements, type Statement } from "./statements";
import { formatDate } from "./values";

const { table, notes } = await loadCsv(sampleCsv());
const statements = buildStatements(table);
const byId = (id: string) => statements.find((s) => s.id === id)!;
const figures = (s: Statement) => s.parts.filter(isFigure).map((f) => f.value);
const labels = (s: Statement) => s.parts.flatMap((p) => (typeof p === "object" && "label" in p ? [p.label] : []));

describe("the sample dataset", () => {
  test("is the same on every run", async () => {
    expect([...sampleCsv()].join("")).toBe([...sampleCsv()].join(""));
    expect(notes).toEqual([]);
  });

  test("every planted problem is found, with the planted size", () => {
    expect(figures(byId("cells"))).toEqual([PLANTED.misshapenRows]);
    expect(figures(byId("duplicates"))[0]).toBe(PLANTED.duplicates);
    expect(figures(byId("mixed:amount"))).toEqual([PLANTED.unreadableAmounts]);
    expect(figures(byId("outliers:amount")).slice(0, 2)).toEqual([1, PLANTED.mistypedAmount]);
    expect(labels(byId(`anomaly:${PLANTED.spikeDay}`))).toContain("Audio");
    expect(byId(`anomaly:${PLANTED.outageDay}`).title).toBe("Unusual drop");
    expect(labels(byId("shift:delivery_days"))).toContain(`Monday ${PLANTED.slowerFrom}`);
    expect(labels(byId("gap:region"))).toEqual(["region", "channel", "Phone"]);
    expect(byId("constant:currency")).toBeDefined();
  });

  test("the chart marks the same two days as the insights", () => {
    const byDay = query({ groupBy: { column: "ordered_at", bucket: "day" }, measures: [{ fn: "count" }] });
    const marked = anomaliesByDate(byDay, runQuery(table, byDay)).map((a) => formatDate(a.key, "day"));
    expect(marked.sort()).toEqual([PLANTED.outageDay, PLANTED.spikeDay]);
    const cut = { ...byDay, limit: 50 };
    expect(anomaliesByDate(cut, runQuery(table, cut))).toEqual([]);
  });

  test("and no other day or lasting change is reported", () => {
    const ids = statements.map((s) => s.id).filter((id) => /^(anomaly|shift)/.test(id));
    expect(ids.sort()).toEqual([`anomaly:${PLANTED.outageDay}`, `anomaly:${PLANTED.spikeDay}`, "shift:delivery_days"].sort());
  });
});

describe("no figure without its query", () => {
  test("the wording holds no digits of its own", () => {
    for (const s of statements) for (const part of s.parts) if (typeof part === "string") expect(part).not.toMatch(/\d/);
  });

  test("every figure is produced again by its query", () => {
    const total = statements.flatMap((s) => s.parts.filter(isFigure)).length;
    expect(total).toBeGreaterThan(30);
    expect(verifyStatements(table, statements)).toEqual({ checked: total, mismatches: [] });
  });

  test("one changed number is caught, and only that one", () => {
    const tampered = structuredClone(statements);
    const target = tampered.find((s) => s.id === "duplicates")!;
    const figure = target.parts.filter(isFigure).at(-1)!;
    const part = target.parts.indexOf(figure);
    const actual = figure.value!;
    figure.value = actual + 0.01;
    expect(verifyStatements(table, tampered).mismatches).toEqual([{ id: "duplicates", part, shown: actual + 0.01, actual }]);
  });

  test("a change to any figure is caught", () => {
    const tampered = structuredClone(statements);
    for (const s of tampered) for (const part of s.parts) if (isFigure(part)) part.value! += 0.01;
    const { checked, mismatches } = verifyStatements(table, tampered);
    expect(mismatches).toHaveLength(checked);
  });

  test("every context view runs, and the listed rows are the ones the figure counts", () => {
    for (const s of statements) {
      const result = runQuery(table, s.view.query);
      if (s.kind === "quality") {
        expect(result.matched).toBe(figures(s)[0]);
        expect(result.rowNumbers!.slice(0, 5)).toEqual(s.firstRows);
      }
    }
  });
});

describe("repeated rows", () => {
  const repeats = async (text: string) => {
    const check = (await loadCsv([text])).table.columns.find((c) => c.name === "(repeats an earlier row)");
    return check ? Array.from(check.codes) : [];
  };

  test("only exact copies count, and the first one is the original", async () => {
    expect(await repeats("a,b\n1,x\n2,x\n1,x\n1,X\n1,x\n1.0,x\n")).toEqual([0, 0, 1, 0, 1, 0]);
  });
  test("cells are compared one by one, not joined", async () => {
    expect(await repeats('a,b\n"1,2",3\n1,"2,3"\n')).toEqual([]);
  });
});

describe("other people's files", () => {
  test.each([
    ["one column", "a\nx\ny\n"],
    ["one row", "a,b\n1,2\n"],
    ["everything missing", "a,b\n,\n,\n"],
    ["a column that takes the name of a check", "(cell count),b\n1,2\n1,2\n3\n"],
    ["no category column", "date,amount\n" + Array.from({ length: 90 }, (_, i) => `2025-0${1 + Math.floor(i / 28)}-${String(1 + (i % 28)).padStart(2, "0")},${i % 5}\n`).join("")],
    ["days without a readable amount", "date,shop,amount\n" + Array.from({ length: 80 }, (_, i) => `${new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)},${"AB"[i % 2]},${i % 20 === 7 ? "pending" : 100 + ((i * 7) % 9)}\n`).join("")],
    ["zero totals", "shop,amount\n" + "A,0\nB,0\n".repeat(20)],
  ])("%s: no crash and every figure checks out", async (_, text) => {
    const { table } = await loadCsv([text]);
    const statements = buildStatements(table);
    expect(verifyStatements(table, statements).mismatches).toEqual([]);
    expect(statements.flatMap(figures)).not.toContain(null);
    expect(new Set(table.columns.map((c) => c.name)).size).toBe(table.columns.length);
  });

  test("with one row per day the main measure is followed, not the row count", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => `${new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)},${i === 40 ? 900 : 100 + ((i * 7) % 5)}\n`);
    const { table } = await loadCsv(["date,sales\n" + rows.join("")]);
    const found = buildStatements(table).find((s) => s.id === "anomaly:2025-02-10")!;
    expect(labels(found)).toContain("sales");
    expect(figures(found)[0]).toBe(900);
  });

  test.each(["2004-01-05", "1900-01-01"])("one mistyped year (%s) does not turn ordinary days into anomalies", async (stray) => {
    const days = Array.from({ length: 200 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
    const rows = days.flatMap((day, i) => Array<string>(20 + ((i * 7919) % 5)).fill(`${day}\n`));
    const { table } = await loadCsv(["day\n", ...rows, stray]);
    expect(buildStatements(table).filter((s) => s.id.startsWith("anomaly"))).toEqual([]);
  });

  test("an even split between groups is not worth a sentence", async () => {
    const { table } = await loadCsv(["shop,sales\n" + "A,10\nB,11\nC,12\n".repeat(10)]);
    expect(buildStatements(table).some((s) => s.id === "largest")).toBe(false);
  });

  test("a group carried by one value says so", async () => {
    const { table } = await loadCsv(["shop,sales\n" + "A,10\nB,11\nC,12\n".repeat(10) + "A,900\n"]);
    const s = buildStatements(table).find((s) => s.id === "largest")!;
    expect(labels(s)).toEqual(["shop", "A", "sales"]);
    expect(figures(s)).toEqual([1000 / 1230, 1000, 1230, 900]);
  });
});
