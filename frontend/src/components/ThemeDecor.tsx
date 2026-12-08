import { useMemo, type CSSProperties } from 'react'
import type { ResolvedTheme } from '../lib/api'

/** "17 days until Christmas", "Christmas is tomorrow", "Merry Christmas!" on the day; null when there's nothing to count. */
export function countdownText(t: ResolvedTheme | null): string | null {
  const c = t?.countdown
  if (!c) return null
  if (c.days === 0) return `${t?.greeting || c.title}!`
  if (c.days === 1) return `${c.title} is tomorrow`
  return `${c.days} days until ${c.title}`
}

/** "Merry Christmas from the Smiths" (or just "Merry Christmas" without a family name). */
export function greetingText(t: ResolvedTheme | null): string | null {
  if (!t?.greeting) return null
  return t.family_name ? `${t.greeting} from the ${t.family_name}` : t.greeting
}

/** One line under a page title: the theme's greeting and its countdown. Nothing for the plain look. */
export function ThemeLine({ theme, className }: { theme: ResolvedTheme | null; className?: string }) {
  if (!theme?.id || !theme.greeting) return null
  const count = countdownText(theme)
  const today = theme.countdown?.days === 0
  return (
    <p className={className ?? 'text-sm font-semibold text-action'}>
      {today ? count : <>{greetingText(theme)}{count && <span className="font-medium text-muted"> · {count}</span>}</>}
    </p>
  )
}

// Advent candles in lighting order: hope, peace, joy (the rose one), love; then the white Christ candle
const CANDLES = [
  { x: 22, h: 30, c: '#6B3FA0' }, { x: 98, h: 30, c: '#6B3FA0' }, { x: 41, h: 34, c: '#D46A9A' }, { x: 79, h: 34, c: '#6B3FA0' },
]

/** The Advent wreath: one more candle lit each Sunday of Advent, the centre one from Christmas Day. */
export function AdventWreath({ lit, className }: { lit: number; className?: string }) {
  const flame = (x: number, top: number) => (
    <g key={`f${x}`}>
      <ellipse cx={x} cy={top - 6} rx={3.6} ry={6.5} fill="#F5B84A" />
      <ellipse cx={x} cy={top - 4.5} rx={1.6} ry={3.4} fill="#FFF3C4" />
    </g>
  )
  return (
    <svg viewBox="0 0 120 84" className={className} role="img"
      aria-label={lit >= 5 ? 'Advent wreath, every candle lit' : `Advent wreath, ${lit} of 4 candles lit`}>
      {CANDLES.map((k, i) => (
        <g key={k.x}>
          <rect x={k.x - 4.5} y={68 - k.h} width={9} height={k.h} rx={2} fill={k.c} />
          {i < lit && flame(k.x, 68 - k.h)}
        </g>
      ))}
      <rect x={55} y={28} width={10} height={40} rx={2} fill="#F4F1EA" stroke="rgb(var(--line))" />
      {lit >= 5 && flame(60, 28)}
      <ellipse cx={60} cy={70} rx={54} ry={11} fill="none" stroke="#2F6B45" strokeWidth={9} />
      <ellipse cx={60} cy={70} rx={54} ry={11} fill="none" stroke="#4E9466" strokeWidth={4} strokeDasharray="3 5" transform="translate(0 -3)" />
      {[[14, 71], [34, 79], [60, 81], [86, 79], [106, 71], [24, 62], [96, 62]].map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r={2.6} fill="#C0262E" />
      ))}
    </svg>
  )
}

/** Gentle falling snow (or drifting stars for the Nativity). Only for the wall and its screensaver: never phones.
 *  Hidden when the device asks for reduced motion (themes.css). */
export function Snowfall({ stars = false, count = 36 }: { stars?: boolean; count?: number }) {
  const flakes = useMemo(() => Array.from({ length: count }, (_, i) => {
    const size = stars ? 8 + Math.random() * 10 : 4 + Math.random() * 7
    return {
      key: i, left: `${Math.random() * 100}%`, width: `${size}px`, height: `${size}px`,
      animationDuration: `${(stars ? 22 : 14) + Math.random() * 16}s`,
      animationDelay: `${-Math.random() * 30}s`,
      '--sway': `${(Math.random() - 0.5) * 12}vw`,
    }
  }), [stars, count])
  return (
    <div className={stars ? 'theme-snow stars' : 'theme-snow'} aria-hidden>
      {flakes.map(({ key, ...style }) => <i key={key} style={style as CSSProperties} />)}
    </div>
  )
}

/** The wall's moving decoration for a theme, if it has one and motion is on. */
export function WallMotion({ theme }: { theme: ResolvedTheme | null }) {
  if (!theme?.motion || theme.id !== 'christmas') return null
  return <Snowfall stars={theme.variant === 'nativity'} count={theme.variant === 'nativity' ? 22 : 40} />
}
