import { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { getCurrentThemes, type ResolvedTheme } from '../lib/api'
import { useAuth } from './useAuth'

/** The theme (holiday or season design) on show. Light or dark is the appearance, see useAppearance. */
interface ThemeContext {
  /** What this login sees in the app */
  mine: ResolvedTheme | null
  /** What the kitchen wall shows (a trial included) */
  wall: ResolvedTheme | null
  /** The one on screen now: the wall's on /display, otherwise this login's */
  current: ResolvedTheme | null
  refresh: () => void
}

const KEY = 'hh_theme_class'   // read by the inline script in index.html so a theme shows before first paint
const Ctx = createContext<ThemeContext | null>(null)

function apply(cls: string) {
  const html = document.documentElement
  html.classList.forEach(c => { if (c.startsWith('theme-') && c !== cls) html.classList.remove(c) })
  if (cls) html.classList.add(cls)
  try { if (cls) localStorage.setItem(KEY, cls); else localStorage.removeItem(KEY) } catch { /* fine */ }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth()
  const { pathname } = useLocation()
  const [themes, setThemes] = useState<{ wall: ResolvedTheme; mine: ResolvedTheme } | null>(null)

  const refresh = useCallback(() => {
    if (!localStorage.getItem('hh_token')) return
    getCurrentThemes().then(setThemes).catch(() => { /* keep what's showing */ })
  }, [])

  useEffect(() => {
    if (!token) { setThemes(null); apply(''); return }
    refresh()
    const id = setInterval(refresh, 15 * 60_000)     // a new day can bring a new theme
    const onShow = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onShow) }
  }, [token, refresh])

  const onWall = pathname.startsWith('/display')
  const current = themes ? (onWall ? themes.wall : themes.mine) : null
  useEffect(() => { if (current) apply(current.class) }, [current?.class])

  return <Ctx.Provider value={{ mine: themes?.mine ?? null, wall: themes?.wall ?? null, current, refresh }}>{children}</Ctx.Provider>
}

export function useTheme() {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useTheme must be inside ThemeProvider')
  return ctx
}
