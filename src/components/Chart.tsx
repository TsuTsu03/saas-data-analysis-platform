import { useEffect, useRef, useState } from "react";
import type { QueryResult, ResultColumn } from "../engine/query";
import { DAY, formatDate, formatNumber, nextBucket, type Bucket } from "../engine/values";
import { formatCell } from "../format";

const MAX_BARS = 20;

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Round steps of 1, 2 or 5 that cover the data and always include zero. */
function ticks(values: number[], count: number): number[] {
  const [min, max] = [Math.min(0, ...values), Math.max(0, ...values)];
  const rough = (max - min || 1) / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  // Half a row makes no sense, so whole numbers get whole steps.
  const least = values.every(Number.isInteger) ? 1 : 0;
  const step = Math.max(least, [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!);
  const out: number[] = [];
  for (let i = Math.floor(min / step); i * step < max + step * 0.999; i++) out.push(i * step);
  return out.length > 1 ? out : [0, step];
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const axisLabel = (value: number) => (Math.abs(value) >= 10_000 ? compact.format(value) : formatNumber(value));

/** Draws the first calculation of a grouped result. The table below it holds the same numbers. */
export function Chart({ result, marks }: { result: QueryResult; marks: number[] }) {
  const [ref, width] = useWidth();
  const [key, value] = result.columns;
  const isLine = key.bucket !== undefined;
  const title = `${value.name} by ${key.bucket ? `${key.bucket} of ${key.name}` : key.name}`;
  const bars = result.rows.filter((r) => r[1] !== null).slice(0, MAX_BARS);
  const notes = [
    isLine && marks.length > 0 && `Rings mark ${marks.length === 1 ? "the period" : `the ${marks.length} periods`} outside the usual range: ${marks.slice(0, 5).map((m) => formatDate(m, key.bucket)).join(", ")}${marks.length > 5 ? " and more" : ""}.`,
    !isLine && result.rows.length > MAX_BARS && `The first ${MAX_BARS} of ${result.rows.length} groups are drawn. The table has the rest.`,
    result.rows.length < result.total && "The limit cuts this result, so the chart is not complete.",
  ].filter(Boolean);

  return (
    <figure className="px-4 pt-4">
      <figcaption>
        <span className="font-semibold">{title}</span>
        {notes.length > 0 && <span className="block text-muted">{notes.join(" ")}</span>}
      </figcaption>
      <div ref={ref} className="relative mt-3">
        {width > 0 && (isLine ? <Line result={result} marks={marks} width={width} title={title} /> : <Bars rows={bars} columns={[key, value]} width={width} title={title} />)}
      </div>
    </figure>
  );
}

function dateTicks(from: number, to: number, bucket: Bucket, most: number): { at: number; text: string }[] {
  const long = to - from > 92 * DAY;
  const all: number[] = [];
  if (long) {
    const first = new Date(from);
    let at = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1);
    for (; at <= to; at = nextBucket(at, "month")) if (at >= from) all.push(at);
  } else {
    for (let at = from; at <= to; at = nextBucket(at, bucket)) all.push(at);
  }
  const every = Math.ceil(all.length / most);
  return all.filter((_, i) => i % every === 0).map((at) => ({ at, text: formatDate(at, long ? "month" : bucket).slice(long || bucket === "month" ? 0 : 5) }));
}

function Line({ result, marks, width, title }: { result: QueryResult; marks: number[]; width: number; title: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [key, value] = result.columns;
  const points = result.rows
    .filter((r) => r[0] !== null)
    .map((r) => ({ at: Number(r[0]), y: r[1] as number | null }))
    .sort((a, b) => a.at - b.at);
  if (points.length === 0) return <p className="pb-4 text-muted">No dates to draw.</p>;

  const height = 260;
  const yTicks = ticks(points.flatMap((p) => p.y ?? []), 4);
  const left = Math.max(...yTicks.map((t) => axisLabel(t).length)) * 7 + 12;
  const box = { left, right: width - 12, top: 22, bottom: height - 26 };
  const [from, to] = [points[0].at, points.at(-1)!.at];
  const x = (at: number) => (to === from ? (box.left + box.right) / 2 : box.left + ((at - from) / (to - from)) * (box.right - box.left));
  const y = (v: number) => box.bottom - ((v - yTicks[0]) / (yTicks.at(-1)! - yTicks[0])) * (box.bottom - box.top);

  // Periods with no value break the line instead of being joined across.
  let path = "";
  let pen = "M";
  for (const p of points) {
    if (p.y === null) pen = "M";
    else {
      path += `${pen}${x(p.at).toFixed(1)},${y(p.y).toFixed(1)}`;
      pen = "L";
    }
  }
  const active = hover === null ? null : points[hover];
  const marked = points.filter((p) => marks.includes(p.at) && p.y !== null);

  return (
    <>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`Line chart of ${title}, from ${formatDate(from, key.bucket)} to ${formatDate(to, key.bucket)}. The table below has every value.`}
        className="block touch-pan-y"
        onPointerMove={(e) => {
          const at = e.clientX - e.currentTarget.getBoundingClientRect().left;
          const share = Math.min(1, Math.max(0, (at - box.left) / (box.right - box.left)));
          const target = from + share * (to - from);
          setHover(points.reduce((best, p, i) => (Math.abs(p.at - target) < Math.abs(points[best].at - target) ? i : best), 0));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <text x={0} y={10} className="fill-muted text-xs">{value.name}</text>
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={box.left} x2={box.right} y1={y(t)} y2={y(t)} className={t === 0 ? "stroke-edge" : "stroke-line"} />
            <text x={box.left - 8} y={y(t) + 4} textAnchor="end" className="fill-muted text-xs">{axisLabel(t)}</text>
          </g>
        ))}
        {dateTicks(from, to, key.bucket!, Math.max(2, Math.floor((box.right - box.left) / 70))).map(({ at, text }) => (
          <g key={at}>
            <line x1={x(at)} x2={x(at)} y1={box.bottom} y2={box.bottom + 4} className="stroke-edge" />
            <text x={x(at)} y={height - 6} textAnchor={x(at) < box.left + 20 ? "start" : x(at) > box.right - 20 ? "end" : "middle"} className="fill-muted text-xs">{text}</text>
          </g>
        ))}
        {active && <line x1={x(active.at)} x2={x(active.at)} y1={box.top} y2={box.bottom} className="stroke-edge" />}
        <path d={path} fill="none" className="stroke-accent" strokeWidth={points.length > 200 ? 1.5 : 2} strokeLinejoin="round" strokeLinecap="round" />
        {points.length === 1 && points[0].y !== null && <circle cx={x(from)} cy={y(points[0].y)} r={4} className="fill-accent" />}
        {marked.map((p) => (
          <circle key={p.at} cx={x(p.at)} cy={y(p.y!)} r={5} className="fill-panel stroke-ink" strokeWidth={2} />
        ))}
        {marked.length <= 3 && marked.map((p) => {
          const nearEnd = x(p.at) > box.right - 130;
          return (
            <text key={p.at} x={x(p.at) + (nearEnd ? -11 : 11)} y={y(p.y!) + 4} textAnchor={nearEnd ? "end" : "start"} className="fill-ink stroke-panel text-xs font-semibold" strokeWidth={3} paintOrder="stroke">
              {formatDate(p.at, key.bucket)}: {formatNumber(p.y!)}
            </text>
          );
        })}
        {active && active.y !== null && <circle cx={x(active.at)} cy={y(active.y)} r={4} className="fill-accent stroke-panel" strokeWidth={2} />}
      </svg>
      {active && (
        <div
          className="pointer-events-none absolute top-0 rounded border border-edge bg-panel px-2 py-1 text-xs whitespace-nowrap"
          style={x(active.at) > width / 2 ? { right: width - x(active.at) + 8 } : { left: x(active.at) + 8 }}
        >
          <span className="font-semibold">{active.y === null ? "no value" : formatNumber(active.y)}</span> <span className="text-muted">{formatDate(active.at, key.bucket)}</span>
        </div>
      )}
    </>
  );
}

function Bars({ rows, columns: [key, value], width, title }: { rows: QueryResult["rows"]; columns: ResultColumn[]; width: number; title: string }) {
  if (rows.length === 0) return <p className="pb-4 text-muted">No values to draw.</p>;
  const labels = rows.map((r) => formatCell(r[0], key) || "(missing)");
  const values = rows.map((r) => Number(r[1]));
  const texts = values.map(formatNumber);
  const left = Math.min(width * 0.36, Math.max(...labels.map((l) => l.length)) * 7.2 + 12);
  const right = width - Math.max(...texts.map((t) => t.length)) * 7.2 - 14;
  const scale = ticks(values, width < 500 ? 2 : 4);
  const x = (v: number) => left + ((v - scale[0]) / (scale.at(-1)! - scale[0])) * (right - left);
  const step = 28;
  const bottom = rows.length * step + 4;
  const fits = Math.max(4, Math.floor((left - 12) / 6.6));

  return (
    <svg width={width} height={bottom + 40} role="img" aria-label={`Bar chart of ${title}. The table below has every value.`} className="block">
      {scale.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={0} y2={bottom} className={t === 0 ? "stroke-edge" : "stroke-line"} />
          <text x={x(t)} y={bottom + 16} textAnchor="middle" className="fill-muted text-xs">{axisLabel(t)}</text>
        </g>
      ))}
      <text x={left} y={bottom + 34} className="fill-muted text-xs">{value.name}</text>
      {values.map((v, i) => {
        const [start, end] = [Math.min(x(0), x(v)), Math.max(x(0), x(v))];
        const y = i * step + 5;
        // Rounded at the value end only, so the bar stays anchored to the zero line.
        const r = Math.min(3, end - start);
        const shape = v >= 0 ? `M${start},${y}H${end - r}q${r},0 ${r},${r}v${18 - 2 * r}q0,${r} ${-r},${r}H${start}Z` : `M${end},${y}H${start + r}q${-r},0 ${-r},${r}v${18 - 2 * r}q0,${r} ${r},${r}H${end}Z`;
        return (
          <g key={i}>
            <title>{`${labels[i]}: ${texts[i]}`}</title>
            <text x={left - 8} y={y + 13} textAnchor="end" className="fill-ink text-xs">{labels[i].length > fits ? `${labels[i].slice(0, fits - 1)}…` : labels[i]}</text>
            <path d={shape} className="fill-accent" />
            <text x={end + 6} y={y + 13} className="fill-ink stroke-panel text-xs" strokeWidth={3} paintOrder="stroke">{texts[i]}</text>
          </g>
        );
      })}
    </svg>
  );
}
