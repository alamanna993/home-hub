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

/** A painted band at the top of a page: the theme's scene, its greeting, countdown and the week of Advent.
 *  Nothing for the plain look. `children` sits above the greeting (the page's own title). */
export function ThemeBanner({ theme, children }: { theme: ResolvedTheme | null; children?: ReactNode }) {
  if (!theme?.id || !theme.greeting) return <>{children}</>
  const count = countdownText(theme)
  const today = theme.countdown?.days === 0
  const advent = adventText(theme.advent, true)
  return (
    <div className="theme-banner">
      <div className="theme-banner-text">
        {children}
        <p className="theme-greeting">{today ? count : greetingText(theme)}</p>
        {!today && count && <p className="theme-count">{count}</p>}
        {advent && <p className="theme-advent">{advent}</p>}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- Advent
const WEEKS = ['First', 'Second', 'Third', 'Fourth']
const CANDLES = ['hope', 'peace', 'joy', 'love']

/** Where we are in Advent, in words: "Second week of Advent" (with `candle`: "...: the candle of peace").
 *  Null outside Advent and from Christmas Day, when the greeting says it all. */
export function adventText(week: number | null | undefined, candle = false): string | null {
  if (!week || week < 1 || week > 4) return null
  const base = `${WEEKS[week - 1]} week of Advent`
  return candle ? `${base}, the candle of ${CANDLES[week - 1]}` : base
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
