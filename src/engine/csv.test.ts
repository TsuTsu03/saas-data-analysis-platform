import { describe, expect, test } from "vitest";
import { CsvReader, detectDelimiter } from "./csv";

function read(chunks: string[]) {
  const records: string[][] = [];
  const reader = new CsvReader((cells) => records.push([...cells]));
  for (const chunk of chunks) reader.push(chunk);
  reader.end();
  return { records, reader };
}

describe("RFC 4180 records", () => {
  test.each([
    ["LF line ends", "a,b\n1,2\n", [["a", "b"], ["1", "2"]]],
    ["CRLF line ends", "a,b\r\n1,2\r\n", [["a", "b"], ["1", "2"]]],
    ["CR line ends", "a,b\r1,2\r", [["a", "b"], ["1", "2"]]],
    ["no newline at the end", "a,b\n1,2", [["a", "b"], ["1", "2"]]],
    ["delimiter inside quotes", 'a,b\n"1,5",2', [["a", "b"], ["1,5", "2"]]],
    ["escaped quotes", 'a,b\n"say ""hi""",""""', [["a", "b"], ['say "hi"', '"']]],
    ["newline inside quotes", 'a,b\n"x\r\ny",2', [["a", "b"], ["x\r\ny", "2"]]],
    ["empty cells at the start, middle and end", "a,b,c\n,,\n1,,3", [["a", "b", "c"], ["", "", ""], ["1", "", "3"]]],
    ["empty quoted cell at the end of the file", 'a,b\n1,""', [["a", "b"], ["1", ""]]],
    ["trailing delimiter at the end of the file", "a,b\n1,", [["a", "b"], ["1", ""]]],
    ["spaces are part of the cell", "a,b\n 1 , 2", [["a", "b"], [" 1 ", " 2"]]],
    ["quote inside an unquoted cell is text", 'a,b\n5" pipe,2', [["a", "b"], ['5" pipe', "2"]]],
    ["byte order mark", "\uFEFFa,b\n1,2", [["a", "b"], ["1", "2"]]],
    ["empty file", "", []],
  ])("%s", (_, text, expected) => {
    expect(read([text]).records).toEqual(expected);
  });

  test("a record split at any position, or any two, reads the same", () => {
    const text = '\uFEFFid;note\r\n1;"a ""b"";\r\nc"\r\n\r\n2;"";\r3;x"y\n4;"end"';
    const whole = read([text]).records;
    expect(whole).toEqual([["id", "note"], ["1", 'a "b";\r\nc'], [""], ["2", "", ""], ["3", 'x"y'], ["4", "end"]]);
    for (let i = 0; i <= text.length; i++) {
      for (let j = i; j <= text.length; j++) {
        expect(read([text.slice(0, i), text.slice(i, j), text.slice(j)]).records, `cut at ${i} and ${j}`).toEqual(whole);
      }
    }
    expect(read([...text]).records).toEqual(whole);
  });

  test("splits after the delimiter is known read the same too", () => {
    const text = "a,b\n" + '"x,""1""\n",2\r\n'.repeat(6000); // longer than the detection sample
    const whole = read([text]).records;
    expect(whole).toHaveLength(6001);
    for (const size of [1, 7, 4096, 65_535, 65_536, 65_537]) {
      const chunks = text.match(new RegExp(`[^]{1,${size}}`, "g"))!;
      expect(read(chunks).records).toEqual(whole);
    }
  });
});

describe("problems are reported", () => {
  test("a quote that never closes, with the line it opened on", () => {
    const { reader, records } = read(['a,b\n1,"x\ny"\n2,"open\n3,4\n']);
    expect(reader.unclosedQuoteLine).toBe(4);
    expect(records.at(-1)).toEqual(["2", "open\n3,4\n"]);
  });

  test("text after a closing quote is kept and its line noted", () => {
    const { reader, records } = read(['a,b\n"x"y,2\n']);
    expect(reader.textAfterQuote).toEqual([2]);
    expect(records[1]).toEqual(["xy", "2"]);
  });
});

describe("delimiter detection", () => {
  test.each([
    ["comma", "a,b,c\n1,2,3\n", ","],
    ["semicolon with decimal commas", "name;price\nx;1,50\ny;2,75\n", ";"],
    ["tab with commas in text", "name\tnote\nx\ta, b\ny\tc, d, e\n", "\t"],
    ["semicolons only inside quotes", 'a,b\n"x;y;z",1\n"p;q",2\n', ","],
    ["single column falls back to comma", "a\n1\n2\n", ","],
  ])("%s", (_, text, expected) => {
    expect(detectDelimiter(text)).toBe(expected);
  });
});
