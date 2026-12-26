/** All dates are read, bucketed and shown in UTC. A date without an offset is taken as UTC. */
export const DAY = 86_400_000;

export type Bucket = "day" | "week" | "month";
export type TypedKind = "number" | "date" | "boolean";
export type Reader = { type: TypedKind; format: string; read: (text: string) => number };

const MISSING = new Set(["", "null", "n/a", "#n/a", "nan"]);

/** "NA" is not here on purpose: it is also a real code (Namibia, North America). */
export const isMissing = (text: string) => MISSING.has(text.trim().toLowerCase());

const NUMBER = /^[-+]?[$€£¥₱]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;
const LEADING_ZERO = /^[-+]?0\d/;

/** NaN when the text is not a number. Codes such as 00123 and integers too long to hold exactly do not count. */
export function readNumber(raw: string): number {
  const text = raw.trim();
  if (!NUMBER.test(text) || LEADING_ZERO.test(text)) return NaN;
  const value = Number(text.replace(/[$€£¥₱,]/g, ""));
  return Number.isInteger(value) && !Number.isSafeInteger(value) ? NaN : value;
}

/** 1.234,56 as written in much of Europe and Latin America. */
export const readCommaNumber = (raw: string) =>
  readNumber(raw.replace(/[.,]/g, (mark) => (mark === "," ? "." : ",")));

const TIME = String.raw`(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?\s?([AP]M)?\s?(Z|[-+]\d{2}:?\d{2})?)?$`;
const YMD = new RegExp(String.raw`^(\d{4})[-/](\d{1,2})[-/](\d{1,2})` + TIME, "i");
const SLASHED = new RegExp(String.raw`^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})` + TIME, "i");

function toUtc(y: number, m: number, d: number, time: (string | undefined)[]): number {
  const [hh = "0", mm = "0", ss = "0", ms = "0", half, zone] = time;
  let hour = Number(hh);
  if (half) {
    if (hour < 1 || hour > 12) return NaN;
    hour = (hour % 12) + (half.toUpperCase() === "PM" ? 12 : 0);
  }
  if (hour > 23 || Number(mm) > 59 || Number(ss) > 59) return NaN;
  const day = new Date(Date.UTC(y, m - 1, d));
  // Date.UTC rolls 30 February into March, so check that the parts survived.
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) return NaN;
  let value = day.getTime() + hour * 3_600_000 + Number(mm) * 60_000 + Number(ss) * 1000 + Number(ms.padEnd(3, "0"));
  if (zone && zone.toUpperCase() !== "Z") {
    const digits = zone.replace(":", "");
    const minutes = Number(digits.slice(1, 3)) * 60 + Number(digits.slice(3, 5));
    value -= (zone[0] === "-" ? -1 : 1) * minutes * 60_000;
  }
  return value;
}

export function readIsoDate(raw: string): number {
  const m = YMD.exec(raw.trim());
  return m ? toUtc(Number(m[1]), Number(m[2]), Number(m[3]), m.slice(4)) : NaN;
}

const readSlashed = (monthFirst: boolean) => (raw: string) => {
  const m = SLASHED.exec(raw.trim());
  if (!m) return NaN;
  return toUtc(Number(m[3]), Number(m[monthFirst ? 1 : 2]), Number(m[monthFirst ? 2 : 1]), m.slice(4));
};

export function readBoolean(raw: string): number {
  const text = raw.trim().toLowerCase();
  if (text === "true" || text === "yes" || text === "y") return 1;
  return text === "false" || text === "no" || text === "n" ? 0 : NaN;
}

/** Tried in this order. On a tie the earlier reader wins, so 1,234 is one thousand and 03/04 is March. */
export const READERS: Reader[] = [
  { type: "number", format: "1,234.56", read: readNumber },
  { type: "number", format: "1.234,56", read: readCommaNumber },
  { type: "date", format: "YYYY-MM-DD", read: readIsoDate },
  { type: "date", format: "MM/DD/YYYY", read: readSlashed(true) },
  { type: "date", format: "DD/MM/YYYY", read: readSlashed(false) },
  { type: "boolean", format: "yes/no", read: readBoolean },
];

export function bucketStart(ms: number, bucket: Bucket): number {
  const day = Math.floor(ms / DAY);
  if (bucket === "day") return day * DAY;
  // 1970-01-01 was a Thursday. Weeks start on Monday.
  if (bucket === "week") return (day - ((((day + 3) % 7) + 7) % 7)) * DAY;
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

export function nextBucket(start: number, bucket: Bucket): number {
  if (bucket !== "month") return start + (bucket === "day" ? DAY : 7 * DAY);
  const date = new Date(start);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

/** First and last millisecond meant by a filter value: 2025-11 is a month, 2025-11-28 a day. */
export function readPeriod(raw: string): [number, number] | null {
  const text = raw.trim();
  const isMonth = /^\d{4}-\d{2}$/.test(text);
  const start = readIsoDate(isMonth ? `${text}-01` : text);
  if (Number.isNaN(start)) return null;
  if (isMonth) return [start, nextBucket(start, "month") - 1];
  return [start, text.includes(":") ? start : start + DAY - 1];
}

const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const SMALL = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 });

export const formatNumber = (value: number) => (Math.abs(value) < 1 ? SMALL : WHOLE).format(value);

export function formatDate(ms: number, bucket?: Bucket): string {
  const iso = new Date(ms).toISOString();
  if (bucket === "month") return iso.slice(0, 7);
  if (bucket || ms % DAY === 0) return iso.slice(0, 10);
  return iso.slice(0, 16).replace("T", " ");
}
