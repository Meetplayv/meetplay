import { useState } from 'react';
import { Empty } from './ui';

const H = 220;
const PAD = { top: 12, right: 12, bottom: 24, left: 34 };

export interface Series {
  label: string;
  /** Tailwind colour token, e.g. `series-1`. Fixed per entity, never per rank. */
  color: 'series-1' | 'series-2';
  /** Null leaves a gap: no data is not the same as zero. */
  values: Array<number | null>;
}

const STROKE = { 'series-1': 'stroke-series-1', 'series-2': 'stroke-series-2' };
const FILL = { 'series-1': 'fill-series-1', 'series-2': 'fill-series-2' };
const BG = { 'series-1': 'bg-series-1', 'series-2': 'bg-series-2' };

const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Whole-number gridlines: nobody can be on 1.5 calls. */
function ticksFor(max: number): number[] {
  let step = 1;
  for (let unit = 1; step * 5 < max; unit *= 10) {
    step = [1, 2, 5, 10].map((m) => m * unit).find((s) => s * 5 >= max) ?? step;
  }
  const count = Math.max(2, Math.ceil(max / step));
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

export function LineChart({ days, series, max: fixedMax, half }: {
  days: string[];
  series: Series[];
  max?: number;
  /** Drawn at half the page width, so the type is not scaled down with it. */
  half?: boolean;
}) {
  const W = half ? 440 : 720;
  const [at, setAt] = useState<number | null>(null);
  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  if (all.length === 0 || (!fixedMax && all.every((v) => v === 0))) return <Empty>Nothing in this period yet.</Empty>;

  const ticks = ticksFor(fixedMax ?? Math.max(...all));
  const max = ticks[ticks.length - 1];
  const x = (i: number) =>
    PAD.left + (days.length === 1 ? 0.5 : i / (days.length - 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => H - PAD.bottom - (v / max) * (H - PAD.top - PAD.bottom);
  const labelEvery = Math.ceil(days.length / (half ? 4 : 6));

  const path = (values: Series['values']) =>
    values
      .map((v, i) => (v === null ? '' : `${i === 0 || values[i - 1] === null ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`))
      .join(' ');

  return (
    <div>
      {series.length > 1 && (
        <div className="flex gap-4 mb-2 text-xs text-muted">
          {series.map((s) => (
            <span key={s.label} className="inline-flex items-center gap-1.5">
              <span className={`w-3 h-0.5 rounded ${BG[s.color]}`} />
              {s.label}
            </span>
          ))}
        </div>
      )}
      <div
        className="relative"
        onMouseLeave={() => setAt(null)}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          const i = Math.round(((px - PAD.left) / (W - PAD.left - PAD.right)) * (days.length - 1));
          setAt(Math.min(days.length - 1, Math.max(0, i)));
        }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img"
          aria-label={`${series.map((s) => s.label).join(' and ')} per day. Values are in the table below.`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="stroke-border" strokeWidth={1} />
              <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" className="fill-muted" fontSize={11}>
                {t.toLocaleString()}
              </text>
            </g>
          ))}
          {days.map((d, i) =>
            i % labelEvery === 0 ? (
              <text key={d} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : 'middle'} className="fill-muted" fontSize={11}>
                {shortDay(d)}
              </text>
            ) : null,
          )}
          {at !== null && <line x1={x(at)} x2={x(at)} y1={PAD.top} y2={H - PAD.bottom} className="stroke-muted" strokeWidth={1} />}
          {series.map((s) => (
            <g key={s.label}>
              <path d={path(s.values)} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={STROKE[s.color]} />
              {/* A day with gaps on both sides has no line to show, so it gets a dot. */}
              {s.values.map((v, i) =>
                v !== null && (i === at || ((s.values[i - 1] ?? null) === null && (s.values[i + 1] ?? null) === null)) ? (
                  <circle key={i} cx={x(i)} cy={y(v)} r={4} className={`${FILL[s.color]} stroke-bg-surface`} strokeWidth={2} />
                ) : null,
              )}
            </g>
          ))}
        </svg>
        {at !== null && (
          <div
            className="absolute top-0 pointer-events-none bg-bg-elevated border border-border rounded-lg px-3 py-2 text-xs text-foreground shadow-lg whitespace-nowrap"
            style={at > days.length / 2 ? { right: `${100 - (x(at) / W) * 100 + 2}%` } : { left: `${(x(at) / W) * 100 + 2}%` }}
          >
            <p className="text-muted mb-1">{shortDay(days[at])}</p>
            {series.map((s) => (
              <p key={s.label} className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${BG[s.color]}`} />
                {s.label}: <strong>{s.values[at] ?? 'none'}</strong>
              </p>
            ))}
          </div>
        )}
      </div>
      <details className="mt-2 text-xs text-muted">
        <summary className="cursor-pointer">View as table</summary>
        <div className="mt-2 max-h-56 overflow-auto">
          <table className="w-full text-left">
            <thead>
              <tr><th className="py-1 font-medium">Day</th>{series.map((s) => <th key={s.label} className="py-1 font-medium">{s.label}</th>)}</tr>
            </thead>
            <tbody className="text-foreground">
              {days.map((d, i) => (
                <tr key={d} className="border-t border-border">
                  <td className="py-1">{shortDay(d)}</td>
                  {series.map((s) => <td key={s.label} className="py-1">{s.values[i] ?? '–'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** Horizontal bars with the value written beside each, so no axis is needed. */
export function Bars({ rows, max, suffix = '' }: {
  rows: Array<{ label: string; value: number }>;
  /** Defaults to the largest value. Pass 100 for percentages. */
  max?: number;
  suffix?: string;
}) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="space-y-2.5">
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-3 text-sm">
          <span className="w-28 flex-shrink-0 text-muted truncate" title={r.label}>{r.label}</span>
          <div className="flex-1 h-3">
            <div className="h-full rounded-r bg-series-1" style={{ width: `${(r.value / top) * 100}%`, minWidth: r.value ? 3 : 0 }} />
          </div>
          <span className="w-12 text-right text-foreground">{r.value.toLocaleString()}{suffix}</span>
        </div>
      ))}
    </div>
  );
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Joins by weekday and hour. One hue, stronger = busier. */
export function HeatMap({ heat }: { heat: number[][] }) {
  const [cell, setCell] = useState<[number, number] | null>(null);
  const max = Math.max(...heat.flat());
  if (max === 0) return <Empty>Nothing in this period yet.</Empty>;
  const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;

  return (
    <div>
      <div className="overflow-x-auto">
        <div className="min-w-[560px]" onMouseLeave={() => setCell(null)}>
          {heat.map((row, d) => (
            <div key={WEEKDAYS[d]} className="flex items-center mb-0.5">
              <span className="w-10 flex-shrink-0 text-xs text-muted">{WEEKDAYS[d].slice(0, 3)}</span>
              {row.map((n, h) => (
                <div
                  key={h}
                  onMouseEnter={() => setCell([d, h])}
                  title={`${WEEKDAYS[d]} ${hour(h)}: ${n}`}
                  className="flex-1 h-6 mr-0.5 rounded-sm bg-bg-elevated overflow-hidden"
                >
                  {n > 0 && <div className="w-full h-full bg-series-1" style={{ opacity: 0.2 + 0.8 * (n / max) }} />}
                </div>
              ))}
            </div>
          ))}
          <div className="flex text-xs text-muted">
            <span className="w-10 flex-shrink-0" />
            {Array.from({ length: 8 }, (_, i) => <span key={i} className="flex-1">{hour(i * 3)}</span>)}
          </div>
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">
        {cell
          ? `${WEEKDAYS[cell[0]]} ${hour(cell[1])}: ${heat[cell[0]][cell[1]]} joined`
          : `Busiest hour: ${max} joined. Hover over a square for its number.`}
      </p>
    </div>
  );
}
