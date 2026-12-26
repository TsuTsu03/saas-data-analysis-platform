import { expect, test } from "vitest";
import { CsvReader } from "./csv";
import { loadCsv } from "./dataset";
import { csvCell, toCsv } from "./export";
import { runQuery } from "./query";
import { query } from "./statements";

test.each([
  ["=HYPERLINK(\"http://x\",\"y\")", '"\'=HYPERLINK(""http://x"",""y"")"'],
  ["@SUM(A1)", "'@SUM(A1)"],
  ["+cmd|' /C calc'!A0", "'+cmd|' /C calc'!A0"],
  ["-2+3", "'-2+3"],
  ["  =1+1", "'  =1+1"],
  ["\t=1+1", '"\'\t=1+1"'],
  ["＝1+1", "'＝1+1"],
  ["-5.20", "-5.20"],
  ["+3", "+3"],
  [-7, "-7"],
  [39298.600000000006, "39298.6"],
  [null, ""],
  ["a,b", '"a,b"'],
  ['say "hi"', '"say ""hi"""'],
  ["two\nlines", '"two\nlines"'],
  ["plain", "plain"],
])("%j is written as %j", (value, expected) => expect(csvCell(value)).toBe(expected));

test("an exported result opens again with the same cells", async () => {
  const { table } = await loadCsv(['id,note,when\n1,"a ""b"", c",2025-01-05\n2,"x\r\ny",\n']);
  const read = (text: string) => {
    const records: string[][] = [];
    const reader = new CsvReader((cells) => records.push([...cells]));
    reader.push(text);
    reader.end();
    return records;
  };
  expect(read(toCsv(runQuery(table, query({}))))).toEqual([["row", "id", "note", "when"], ["1", "1", 'a "b", c', "2025-01-05"], ["2", "2", "x\r\ny", ""]]);
  const byMonth = runQuery(table, query({ groupBy: { column: "when", bucket: "month" }, measures: [{ fn: "count" }] }));
  expect(read(toCsv(byMonth))).toEqual([["when", "rows"], ["2025-01", "1"], ["", "1"]]);
});
