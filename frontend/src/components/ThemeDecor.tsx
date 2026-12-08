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

/** Nativity: the star over Bethlehem, its light falling on the stable and the manger. */
export function NativityScene({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 140 90" className={className} role="img" aria-label="The star over the stable in Bethlehem">
      <defs>
        <radialGradient id="nat-glow"><stop offset="0" stopColor="rgb(var(--deco-2))" stopOpacity="0.55" /><stop offset="1" stopColor="rgb(var(--deco-2))" stopOpacity="0" /></radialGradient>
        <linearGradient id="nat-beam" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="rgb(var(--deco-2))" stopOpacity="0.5" /><stop offset="1" stopColor="rgb(var(--deco-2))" stopOpacity="0" /></linearGradient>
      </defs>
      <circle cx={70} cy={16} r={16} fill="url(#nat-glow)" />
      <polygon points="70,40 63,86 77,86" fill="url(#nat-beam)" />
      <path d="M70 2 L73 13 L84 16 L73 19 L70 34 L67 19 L56 16 L67 13 Z" fill="rgb(var(--deco-2))" />
      {/* the stable: roof, posts, and the manger inside */}
      <g fill="rgb(var(--ink) / 0.78)">
        <path d="M40 62 L70 46 L100 62 L96 64 L70 50 L44 64 Z" />
        <rect x={47} y={62} width={4} height={26} />
        <rect x={89} y={62} width={4} height={26} />
        <path d="M60 80 L80 80 L77 88 L63 88 Z" />
        <path d="M58 78 L62 74 M82 78 L78 74" stroke="rgb(var(--ink) / 0.78)" strokeWidth={2} />
      </g>
      <rect x={30} y={87.5} width={80} height={2.5} rx={1} fill="rgb(var(--ink) / 0.5)" />
    </svg>
  )
}

/** Traditional: a pine garland swagged across the top of the wall, with berries and gold baubles. */
export function Garland({ className }: { className?: string }) {
  const swags = 8
  return (
    <svg viewBox={`0 0 ${swags * 100} 40`} preserveAspectRatio="none" className={className} aria-hidden>
      {Array.from({ length: swags }, (_, i) => {
        const x = i * 100
        return (
          <g key={i}>
            <path d={`M${x} 4 Q${x + 50} 34 ${x + 100} 4`} fill="none" stroke="#2F6B45" strokeWidth={9} strokeLinecap="round" />
            <path d={`M${x} 4 Q${x + 50} 34 ${x + 100} 4`} fill="none" stroke="#4E9466" strokeWidth={3} strokeDasharray="4 7" />
            <circle cx={x + 50} cy={24} r={5.5} fill="rgb(var(--deco-3))" />
            <circle cx={x + 30} cy={17} r={3} fill="#C0262E" /><circle cx={x + 70} cy={17} r={3} fill="#C0262E" />
            <circle cx={x} cy={5} r={4.5} fill="#C0262E" />
          </g>
        )
      })}
    </svg>
  )
}

/** The wall's still decoration for a theme: shown on every wall, phones held upright included (nothing moves). */
export function WallDecor({ theme, where }: { theme: ResolvedTheme | null; where: 'top' | 'header' }) {
  if (theme?.id !== 'christmas') return null
  if (where === 'top') return theme.variant === 'traditional' ? <Garland className="wall-garland" /> : null
  return theme.variant === 'nativity' ? <NativityScene className="wall-nativity" /> : null
}
