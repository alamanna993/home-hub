import { useId } from 'react'
import { cn } from '../../lib/utils'

/** Calories eaten against the goal: a ring with what is left in the middle. */
export function CalorieRing({ eaten, target, size = 168 }: { eaten: number; target: number | null; size?: number }) {
  const stroke = 14
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const frac = target ? Math.max(0, Math.min(eaten / target, 1)) : 0   // "eaten" is net of workouts, so it can be below 0
  const over = !!target && eaten > target
  const left = target ? Math.round(target - eaten) : null
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}
      role="img" aria-label={target ? `${Math.round(eaten)} of ${target} calories so far (eaten minus workouts), ${left! >= 0 ? `${left} left` : `${-left!} over`}` : `${Math.round(eaten)} calories so far`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-ink/[0.08]" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - frac)}
          className={cn('transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none', over ? 'stroke-danger' : 'stroke-action')} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        {left != null ? (
          <>
            <span className={cn('tnum text-3xl font-semibold leading-none', over ? 'text-danger' : 'text-ink')}>{Math.abs(left)}</span>
            <span className="mt-1 text-xs text-muted">{over ? 'kcal over' : 'kcal left'}</span>
          </>
        ) : (
          <>
            <span className="tnum text-3xl font-semibold leading-none text-ink">{Math.round(eaten)}</span>
            <span className="mt-1 text-xs text-muted">kcal eaten</span>
          </>
        )}
      </div>
    </div>
  )
}

export const MACROS = [
  { id: 'carbs', label: 'Carbs', bar: 'bg-honey', dot: 'bg-honey' },
  { id: 'protein', label: 'Protein', bar: 'bg-action', dot: 'bg-action' },
  { id: 'fat', label: 'Fat', bar: 'bg-warn', dot: 'bg-warn' },
] as const

/** Carbs, protein and fat as three bars against their goals. */
export function MacroBars({ totals, target }: {
  totals: { carbs: number; protein: number; fat: number }
  target: { carbs: number | null; protein: number | null; fat: number | null }
}) {
  return (
    <ul className="grid grid-cols-3 gap-3">
      {MACROS.map(m => {
        const v = totals[m.id]
        const t = target[m.id]
        const pct = t ? Math.min(100, (v / t) * 100) : 0
        return (
          <li key={m.id} className="min-w-0">
            <p className="text-xs font-medium text-muted">{m.label}</p>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-ink/[0.08]" role="img"
              aria-label={`${m.label}: ${Math.round(v)} g${t ? ` of ${t} g` : ''}`}>
              <div className={cn('h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none', m.bar)} style={{ width: `${pct}%` }} />
            </div>
            <p className="tnum mt-1 text-ui text-ink">
              {Math.round(v)}<span className="text-muted">{t ? ` / ${t} g` : ' g'}</span>
            </p>
          </li>
        )
      })}
    </ul>
  )
}

/** Bars over time (calories per day, or per month on the longer views) with the goal as a line. */
export function BarSeries({ data, target, targetLabel, unit = '', tone = 'bg-action', labelFor, className }: {
  data: { key: string; value: number; label: string; logged: boolean }[]
  target?: number | null
  /** Text for the goal line when the plain number isn't right (water in ounces) */
  targetLabel?: string
  unit?: string
  tone?: string
  labelFor: (key: string, i: number, n: number) => string
  className?: string
}) {
  const max = Math.max(1, ...data.map(d => d.value), target ?? 0) * 1.08
  const n = data.length
  const every = n > 14 ? Math.ceil(n / 6) : 1
  return (
    <div className={className}>
      <div className="relative flex h-44 items-end gap-[3px]" role="img"
        aria-label={`Bar chart, ${data.filter(d => d.logged).length} of ${n} periods logged`}>
        {target ? (
          <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-muted/60" style={{ bottom: `${(target / max) * 100}%` }}>
            <span className="absolute -top-5 right-0 rounded bg-surface px-1 text-xs text-muted tnum">{targetLabel ?? `goal ${Math.round(target)}`}</span>
          </div>
        ) : null}
        {data.map(d => (
          <div key={d.key} title={`${d.label}: ${d.logged ? `${Math.round(d.value)}${unit}` : 'nothing logged'}`}
            className="flex h-full min-w-0 flex-1 items-end">
            <div className={cn('w-full rounded-t-[4px] transition-[height] duration-500 motion-reduce:transition-none',
              d.logged ? tone : 'bg-ink/[0.08]')}
              style={{ height: d.logged ? `${Math.max(2, (d.value / max) * 100)}%` : '3px' }} />
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex gap-[3px]" aria-hidden>
        {data.map((d, i) => (
          <span key={d.key} className="min-w-0 flex-1 text-center text-[11px] leading-4 text-muted">
            {i % every === 0 || i === n - 1 ? labelFor(d.key, i, n) : ''}
          </span>
        ))}
      </div>
    </div>
  )
}

/** A line over time (weight), with an optional goal line. x is the date, so uneven gaps look right. */
export function LineSeries({ points, goal, format, className }: {
  points: { x: number; y: number; label: string }[]
  goal?: number | null
  format: (y: number) => string
  className?: string
}) {
  const id = useId()
  const W = 600, H = 200, padL = 8, padR = 8, padT = 14, padB = 22
  if (points.length === 0) return null
  const ys = [...points.map(p => p.y), ...(goal != null ? [goal] : [])]
  let lo = Math.min(...ys), hi = Math.max(...ys)
  if (hi - lo < 1) { lo -= 0.5; hi += 0.5 }
  const span = hi - lo
  lo -= span * 0.12; hi += span * 0.12
  const x0 = Math.min(...points.map(p => p.x)), x1 = Math.max(...points.map(p => p.x))
  const X = (x: number) => padL + (x1 === x0 ? (W - padL - padR) / 2 : ((x - x0) / (x1 - x0)) * (W - padL - padR))
  const Y = (y: number) => padT + (1 - (y - lo) / (hi - lo)) * (H - padT - padB)
  const line = points.map(p => `${X(p.x)},${Y(p.y)}`).join(' ')
  const area = `${X(points[0].x)},${H - padB} ${line} ${X(points[points.length - 1].x)},${H - padB}`
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={cn('h-auto w-full', className)} role="img"
      aria-label={`Line chart from ${format(points[0].y)} to ${format(points[points.length - 1].y)}`}>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" className="[stop-color:rgb(var(--action))]" stopOpacity="0.22" />
          <stop offset="1" className="[stop-color:rgb(var(--action))]" stopOpacity="0" />
        </linearGradient>
      </defs>
      {goal != null && (
        <g>
          <line x1={padL} x2={W - padR} y1={Y(goal)} y2={Y(goal)} strokeDasharray="5 5" className="stroke-muted/70" strokeWidth="1.5" />
          <text x={W - padR} y={Y(goal) - 5} textAnchor="end" className="fill-muted" fontSize="12">goal {format(goal)}</text>
        </g>
      )}
      {points.length > 1 && <polygon points={area} fill={`url(#${id})`} />}
      {points.length > 1 && <polyline points={line} fill="none" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" className="stroke-action" />}
      {points.map((p, i) => (
        <circle key={i} cx={X(p.x)} cy={Y(p.y)} r={points.length > 40 ? 2 : 4} className="fill-surface stroke-action" strokeWidth="2.5">
          <title>{`${p.label}: ${format(p.y)}`}</title>
        </circle>
      ))}
      <text x={X(points[0].x)} y={H - 4} fontSize="12" className="fill-muted" textAnchor="start">{points[0].label}</text>
      {points.length > 1 && <text x={X(points[points.length - 1].x)} y={H - 4} fontSize="12" className="fill-muted" textAnchor="end">{points[points.length - 1].label}</text>}
    </svg>
  )
}
