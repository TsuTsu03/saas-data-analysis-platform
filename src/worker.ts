import { loadCsv, type Loaded } from "./engine/dataset";
import { runQuery, type Query, type QueryResult } from "./engine/query";
import { sampleCsv } from "./engine/sample";
import { anomaliesByDate } from "./engine/series";
import { buildStatements, verifyStatements, type Statement } from "./engine/statements";
import type { Column } from "./engine/table";

export type ColumnInfo = Omit<Column, "codes" | "dict" | "missing" | "nums">;
export type Dataset = {
  name: string;
  isSample: boolean;
  bytes: number;
  rows: number;
  delimiter: string;
  notes: string[];
  columns: ColumnInfo[];
  statements: Statement[];
  /** Measured for this run: reading the text into columns, then everything after it. */
  readMs: number;
  checkMs: number;
};
export type Progress = { step: string; share: number | null; rows: number };
export type Answer = { result: QueryResult; marks: number[]; ms: number };
export type Verdict = ReturnType<typeof verifyStatements>;

export type Request = { type: "open"; file: File | null } | { type: "query"; id: number; query: Query } | { type: "verify"; id: number; statements: Statement[] };
export type Reply =
  | { type: "progress"; progress: Progress }
  | { type: "opened"; dataset: Dataset }
  | { type: "failed"; message: string }
  | { type: "answer"; id: number; value: Answer | Verdict }
  | { type: "refused"; id: number; message: string };

const reply = (message: Reply) => postMessage(message);
let loaded: Loaded;

const messageOf = (error: unknown) =>
  error instanceof RangeError ? "This device ran out of memory for the file. Try a smaller one." : error instanceof Error ? error.message : String(error);

async function* readFile(file: File, onBytes: (bytes: number) => void) {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const encoding = head[0] === 0xff && head[1] === 0xfe ? "utf-16le" : head[0] === 0xfe && head[1] === 0xff ? "utf-16be" : "utf-8";
  const decoder = new TextDecoder(encoding);
  const reader = file.stream().getReader();
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    onBytes(bytes);
    yield decoder.decode(value, { stream: true });
  }
  yield decoder.decode();
}

async function open(file: File | null) {
  // Built before the clock starts, so the reading speed is about reading.
  const sample = file ? [] : [...sampleCsv()];
  const bytes = file?.size ?? sample.reduce((sum, text) => sum + text.length, 0);
  let done = 0;
  let shownAt = 0;
  const started = performance.now();
  let readAt = started;
  const chunks = file ? readFile(file, (n) => (done = n)) : sample;
  loaded = await loadCsv(chunks, (rows) => {
    readAt = performance.now();
    if (readAt - shownAt < 80) return;
    shownAt = readAt;
    reply({ type: "progress", progress: { step: "Reading rows", share: file && bytes ? done / bytes : null, rows } });
  });
  const { table, delimiter, notes } = loaded;
  reply({ type: "progress", progress: { step: "Checking and looking for changes", share: null, rows: table.rowCount } });
  const statements = buildStatements(table);
  const ended = performance.now();
  reply({
    type: "opened",
    dataset: {
      name: file?.name ?? "sample-orders.csv",
      isSample: !file,
      bytes,
      rows: table.rowCount,
      delimiter,
      notes,
      statements,
      columns: table.columns.map(({ codes, dict, missing, nums, ...info }) => info),
      readMs: readAt - started,
      checkMs: ended - readAt,
    },
  });
}

onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.type === "open") {
    open(data.file).catch((error) => reply({ type: "failed", message: messageOf(error) }));
    return;
  }
  const { id } = data;
  try {
    if (data.type === "verify") return reply({ type: "answer", id, value: verifyStatements(loaded.table, data.statements) });
    const started = performance.now();
    const result = runQuery(loaded.table, data.query);
    const ms = performance.now() - started;
    reply({ type: "answer", id, value: { result, marks: anomaliesByDate(data.query, result).map((a) => a.key), ms } });
  } catch (error) {
    reply({ type: "refused", id, message: messageOf(error) });
  }
};
