export type Delimiter = "," | ";" | "\t";

const DELIMITERS: Delimiter[] = [",", ";", "\t"];
const SAMPLE = 65_536;
const QUOTE = 34;
const LF = 10;
const CR = 13;

const START = 0;
const UNQUOTED = 1;
const QUOTED = 2;
const QUOTE_SEEN = 3;

/**
 * Streaming CSV reader for RFC 4180. All state lives between calls to `push`, so a record may be
 * split across chunks at any character. Beyond the RFC it accepts LF or CR line ends, a BOM,
 * and `;` or tab as the delimiter.
 *
 * `onRecord` receives an array that is reused for the next record: copy it if you keep it.
 */
export class CsvReader {
  delimiter: Delimiter | null;
  /** Line where a quoted field opened and never closed, if the file ended inside one. */
  unclosedQuoteLine: number | null = null;
  /** Lines with text after a closing quote, which the RFC forbids. The text is kept. */
  textAfterQuote: number[] = [];

  private onRecord: (cells: string[]) => void;
  private started = false;
  private held = "";
  private state = START;
  private skipLf = false;
  private field = "";
  private cells: string[] = [];
  private line = 1;
  private quoteLine = 1;

  constructor(onRecord: (cells: string[]) => void, delimiter: Delimiter | null = null) {
    this.onRecord = onRecord;
    this.delimiter = delimiter;
  }

  push(text: string) {
    if (this.started) return this.scan(text);
    this.held += text;
    if (this.held.length >= SAMPLE) this.begin();
  }

  end() {
    if (!this.started) this.begin();
    if (this.state === QUOTED) this.unclosedQuoteLine = this.quoteLine;
    if (this.state !== START || this.cells.length > 0) this.endRecord();
  }

  private begin() {
    const text = this.held.charCodeAt(0) === 0xfeff ? this.held.slice(1) : this.held;
    this.held = "";
    this.started = true;
    // Always the same prefix, so chunk size cannot change the detected delimiter.
    this.delimiter ??= detectDelimiter(text.slice(0, SAMPLE - 1));
    this.scan(text);
  }

  private endField() {
    this.cells.push(this.field);
    this.field = "";
    this.state = START;
  }

  private endRecord() {
    this.endField();
    this.onRecord(this.cells);
    this.cells.length = 0;
  }

  private scan(text: string) {
    const delimiter = this.delimiter!.charCodeAt(0);
    const n = text.length;
    let i = 0;
    while (i < n) {
      if (this.state === QUOTED) {
        const close = text.indexOf('"', i);
        const run = text.slice(i, close < 0 ? n : close);
        for (let at = run.indexOf("\n"); at >= 0; at = run.indexOf("\n", at + 1)) this.line++;
        this.field += run;
        if (close < 0) return;
        this.state = QUOTE_SEEN;
        i = close + 1;
        continue;
      }

      let c = text.charCodeAt(i);
      if (this.skipLf) {
        this.skipLf = false;
        if (c === LF) {
          i++;
          continue;
        }
      }
      if (this.state === QUOTE_SEEN) {
        if (c === QUOTE) {
          this.field += '"';
          this.state = QUOTED;
          i++;
          continue;
        }
        if (c !== delimiter && c !== LF && c !== CR) this.textAfterQuote.push(this.line);
        this.state = UNQUOTED;
      } else if (this.state === START && c === QUOTE) {
        this.state = QUOTED;
        this.quoteLine = this.line;
        i++;
        continue;
      }

      let j = i;
      while (j < n) {
        c = text.charCodeAt(j);
        if (c === delimiter || c === LF || c === CR) break;
        j++;
      }
      if (j > i) {
        this.field += text.slice(i, j);
        this.state = UNQUOTED;
      }
      if (j === n) return;
      if (c === delimiter) {
        this.endField();
      } else {
        this.line++;
        this.skipLf = c === CR;
        this.endRecord();
      }
      i = j + 1;
    }
  }
}

/** The delimiter that splits the header and keeps the most records the same width as the header. */
export function detectDelimiter(sample: string): Delimiter {
  let best: Delimiter = ",";
  let bestScore = 0;
  for (const delimiter of DELIMITERS) {
    const widths: number[] = [];
    const reader = new CsvReader((cells) => widths.push(cells.length), delimiter);
    reader.push(sample);
    reader.end();
    if (widths.length > 2) widths.pop(); // the sample may cut the last record short
    if (widths[0] < 2) continue;
    const share = widths.filter((w) => w === widths[0]).length / widths.length;
    const score = share + widths[0] / 1e6;
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}
