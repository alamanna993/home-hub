import { createContext, useContext, useEffect, useState, ReactNode } from 'react'

export type AppearancePref = 'system' | 'light' | 'dark'
interface AppearanceContext {
  pref: AppearancePref
  resolved: 'light' | 'dark'
  setPref: (p: AppearancePref) => void
}

const KEY = 'hh_theme'
const media = () => window.matchMedia('(prefers-color-scheme: dark)')
const Ctx = createContext<AppearanceContext | null>(null)

function readPref(): AppearancePref {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch { /* storage blocked — follow the device */ }
  return 'system'
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [pref, setPrefState] = useState<AppearancePref>(readPref)
  const [systemDark, setSystemDark] = useState(() => media().matches)

  useEffect(() => {
    const mq = media()
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const resolved = pref === 'system' ? (systemDark ? 'dark' : 'light') : pref

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolved === 'dark')
  }, [resolved])

  function setPref(p: AppearancePref) {
    setPrefState(p)
    try { localStorage.setItem(KEY, p) } catch { /* not persisted; still applies this session */ }
  }

  return <Ctx.Provider value={{ pref, resolved, setPref }}>{children}</Ctx.Provider>
}

export function useAppearance() {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useAppearance must be inside AppearanceProvider')
  return ctx
}
