import { useMemo, type CSSProperties, type ReactNode } from 'react'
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

/** A painted band at the top of a page: the theme's scene, its greeting and countdown, and the Advent wreath.
 *  Nothing for the plain look. `children` sits above the greeting (the page's own title). */
export function ThemeBanner({ theme, children }: { theme: ResolvedTheme | null; children?: ReactNode }) {
  if (!theme?.id || !theme.greeting) return <>{children}</>
  const count = countdownText(theme)
  const today = theme.countdown?.days === 0
  return (
    <div className="theme-banner">
      {theme.advent != null && <AdventWreath lit={theme.advent} className="theme-banner-wreath" />}
      <div className="theme-banner-text">
        {children}
        <p className="theme-greeting">{today ? count : greetingText(theme)}</p>
        {!today && count && <p className="theme-count">{count}</p>}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- the Advent wreath
// A ring of fir seen a little from above. Sprigs behind the candles are drawn first, the front ones last,
// so the candles stand in the greenery rather than on top of it.
const CX = 80, CY = 76, RX = 60, RY = 15
const GREENS = ['#1B4430', '#2A6141', '#3A7A52', '#22543A', '#4C8C5F']
const SPRIGS = Array.from({ length: 56 }, (_, i) => {
  const a = (i / 56) * Math.PI * 2 + (i % 3) * 0.04
  return { a, x: CX + RX * Math.cos(a), y: CY + RY * Math.sin(a), c: GREENS[(i * 7) % GREENS.length], r: ((i * 37) % 60) - 30 }
})
const BERRIES = [0.35, 1.25, 2.2, 2.95, 4.0, 5.2].map(a => ({ x: CX + (RX + 2) * Math.cos(a), y: CY + (RY + 3) * Math.sin(a), front: Math.sin(a) > 0 }))
const CONES = [0.8, 2.6, 4.6].map(a => ({ x: CX + RX * Math.cos(a), y: CY + RY * Math.sin(a) + 2 }))

// candles in lighting order (hope, peace, joy, love): two at the back of the ring, two at the front
const CANDLES = [
  { a: 3.55, c: ['#4A2675', '#7B4BB0'] },  // back left
  { a: 5.87, c: ['#4A2675', '#7B4BB0'] },  // back right
  { a: 0.6, c: ['#B04C79', '#E08AB0'] },   // front right: the rose candle
  { a: 2.55, c: ['#4A2675', '#7B4BB0'] },  // front left
].map(k => ({ ...k, x: CX + RX * 0.86 * Math.cos(k.a), y: CY + RY * 0.86 * Math.sin(k.a) }))

function Sprig({ x, y, c, r }: { x: number; y: number; c: string; r: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${r})`}>
      <ellipse rx={9} ry={3.2} fill={c} />
      <ellipse rx={7} ry={2.2} fill={c} transform="rotate(38)" opacity={0.9} />
      <ellipse rx={7} ry={2.2} fill={c} transform="rotate(-38)" opacity={0.9} />
    </g>
  )
}

function Flame({ x, top }: { x: number; top: number }) {
  return (
    <g className="theme-flame" style={{ transformOrigin: `${x}px ${top}px` }}>
      <circle cx={x} cy={top - 6} r={13} fill="url(#wr-glow)" />
      <path d={`M${x} ${top - 15} C${x + 4.5} ${top - 8} ${x + 4} ${top - 2} ${x} ${top} C${x - 4} ${top - 2} ${x - 4.5} ${top - 8} ${x} ${top - 15} Z`} fill="#F7B248" />
      <path d={`M${x} ${top - 9} C${x + 2} ${top - 5} ${x + 1.8} ${top - 1.5} ${x} ${top - 0.5} C${x - 1.8} ${top - 1.5} ${x - 2} ${top - 5} ${x} ${top - 9} Z`} fill="#FFF4CF" />
    </g>
  )
}

function Candle({ x, y, h, c, lit, id }: { x: number; y: number; h: number; c: [string, string] | string[]; lit: boolean; id: string }) {
  const top = y - h
  return (
    <g>
      <defs>
        <linearGradient id={id} x1="0" x2="1">
          <stop offset="0" stopColor={c[1]} /><stop offset="0.45" stopColor={c[1]} /><stop offset="1" stopColor={c[0]} />
        </linearGradient>
      </defs>
      <rect x={x - 5} y={top} width={10} height={h} rx={1.5} fill={`url(#${id})`} />
      <ellipse cx={x} cy={top} rx={5} ry={1.6} fill={c[1]} />
      <line x1={x} y1={top} x2={x} y2={top - 3} stroke="#2A2018" strokeWidth={1} />
      {lit && <Flame x={x} top={top - 2} />}
    </g>
  )
}

/** The Advent wreath: one more candle lit each Sunday of Advent, the white centre one from Christmas Day. */
export function AdventWreath({ lit, className }: { lit: number; className?: string }) {
  const back = SPRIGS.filter(s => Math.sin(s.a) <= 0)
  const front = SPRIGS.filter(s => Math.sin(s.a) > 0)
  const order = CANDLES.map((k, i) => ({ ...k, i })).sort((p, q) => p.y - q.y)
  return (
    <svg viewBox="0 0 160 100" className={className} role="img"
      aria-label={lit >= 5 ? 'Advent wreath, every candle lit' : `Advent wreath, ${lit} of 4 candles lit`}>
      <defs>
        <radialGradient id="wr-glow"><stop offset="0" stopColor="#FFD27A" stopOpacity="0.55" /><stop offset="1" stopColor="#FFD27A" stopOpacity="0" /></radialGradient>
        <radialGradient id="wr-berry" cx="0.35" cy="0.35"><stop offset="0" stopColor="#F2646A" /><stop offset="1" stopColor="#8E1520" /></radialGradient>
      </defs>
      <ellipse cx={CX} cy={CY + 6} rx={RX + 8} ry={RY + 4} fill="#000" opacity={0.18} />
      {back.map((s, i) => <Sprig key={`b${i}`} {...s} />)}
      {order.filter(k => Math.sin(k.a) <= 0).map(k => <Candle key={k.i} id={`wr-c${k.i}`} x={k.x} y={k.y} h={34} c={k.c} lit={k.i < lit} />)}
      <Candle id="wr-cc" x={CX} y={CY - 1} h={44} c={['#D9D2C3', '#FBF8F1']} lit={lit >= 5} />
      {front.map((s, i) => <Sprig key={`f${i}`} {...s} />)}
      {CONES.map((p, i) => <ellipse key={`p${i}`} cx={p.x} cy={p.y} rx={4.5} ry={3} fill="#6B4426" stroke="#3E2614" strokeWidth={0.8} strokeDasharray="1.5 1.2" />)}
      {order.filter(k => Math.sin(k.a) > 0).map(k => <Candle key={k.i} id={`wr-c${k.i}`} x={k.x} y={k.y} h={34} c={k.c} lit={k.i < lit} />)}
      {BERRIES.filter(b => b.front).map((b, i) => (
        <g key={`r${i}`}>
          <circle cx={b.x - 2.6} cy={b.y} r={2.4} fill="url(#wr-berry)" />
          <circle cx={b.x + 2.2} cy={b.y - 0.8} r={2.4} fill="url(#wr-berry)" />
          <circle cx={b.x} cy={b.y + 2.4} r={2.4} fill="url(#wr-berry)" />
        </g>
      ))}
    </svg>
  )
}

// ---------------------------------------------------------------- motion (the wall and its screensaver only)
/** Snow with some depth: small sharp flakes far away, a few large soft ones close by.
 *  Hidden when the device asks for reduced motion (themes.css). */
export function Snowfall({ count = 48 }: { count?: number }) {
  const flakes = useMemo(() => Array.from({ length: count }, (_, i) => {
    const near = i % 7 === 0
    const size = near ? 10 + Math.random() * 8 : 3 + Math.random() * 5
    return {
      key: i, left: `${Math.random() * 100}%`, width: `${size}px`, height: `${size}px`,
      filter: near ? 'blur(2px)' : undefined, opacity: near ? 0.55 : 0.5 + Math.random() * 0.4,
      animationDuration: `${(near ? 9 : 16) + Math.random() * 14}s`,
      animationDelay: `${-Math.random() * 30}s`,
      '--sway': `${(Math.random() - 0.5) * 10}vw`,
    }
  }), [count])
  return (
    <div className="theme-snow" aria-hidden>
      {flakes.map(({ key, ...style }) => <i key={key} style={style as CSSProperties} />)}
    </div>
  )
}

/** The Nativity's night sky: a handful of stars that slowly brighten and fade. */
export function Twinkle({ count = 26 }: { count?: number }) {
  const stars = useMemo(() => Array.from({ length: count }, (_, i) => ({
    key: i, left: `${Math.random() * 100}%`, top: `${Math.random() * 42}%`,
    width: `${3 + Math.random() * 5}px`, height: `${3 + Math.random() * 5}px`,
    animationDuration: `${3 + Math.random() * 5}s`, animationDelay: `${-Math.random() * 8}s`,
  })), [count])
  return (
    <div className="theme-twinkle" aria-hidden>
      {stars.map(({ key, ...style }) => <i key={key} style={style} />)}
    </div>
  )
}

/** The wall's moving decoration for a theme, if it has one and motion is on. */
export function WallMotion({ theme }: { theme: ResolvedTheme | null }) {
  if (!theme?.motion || theme.id !== 'christmas') return null
  return theme.variant === 'nativity' ? <Twinkle /> : <Snowfall />
}
