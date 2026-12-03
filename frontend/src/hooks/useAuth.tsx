import { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import axios from 'axios'
import { clearSession, resumeSession, storeSession, type SignedIn } from '../lib/session'

interface AuthState { username: string | null; token: string | null; role: string | null; mustChange: boolean }

/** Who this login is on the chore chart */
export interface LinkedPerson { id: number; name: string; icon?: string | null; color?: string | null; photo_url?: string | null }
/** person: has a personal space (Me, diary). service: a shared screen with no personal data. */
export type AccountKind = 'person' | 'service'

/** What the password step asks for next */
export type PasswordStep =
  | { kind: 'done'; data: SignedIn }
  | { kind: 'code'; mfaToken: string }    // they have 2FA: enter the authenticator code
  | { kind: 'setup'; mfaToken: string }   // 2FA is required and not set up yet

interface AuthContext extends AuthState {
  /** The password step. Signs in only when no code is needed */
  login: (username: string, password: string) => Promise<PasswordStep>
  /** Store a finished sign-in (after the code or the 2FA setup step) */
  signedIn: (data: SignedIn) => void
  /** The temporary password was replaced */
  changedPassword: () => void
  /** Signs this device out on the server too, so it can't come back from its cookie. Through Cloudflare, also
   *  signs out of Cloudflare (the page goes there). */
  logout: () => void
  isAuthenticated: boolean
  isAdmin: boolean
  /** person or service (kept on the device so the right tabs show at once) */
  kind: AccountKind
  /** Their person on the chore chart, once linked */
  member: LinkedPerson | null
  /** Ask the server again (after linking themselves, say) */
  refreshMe: () => void
  /** Their login name changed: keep this device signed in under the new name */
  renamed: (username: string) => void
  /** False until the server has said whether this device is still signed in */
  ready: boolean
}

const Ctx = createContext<AuthContext | null>(null)

const fromStorage = (): AuthState => ({
  token: localStorage.getItem('hh_token'),
  username: localStorage.getItem('hh_user'),
  role: localStorage.getItem('hh_role'),
  mustChange: localStorage.getItem('hh_must_change') === '1',
})

export function AuthProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<AuthState>(fromStorage)
  const [ready, setReady] = useState(false)
  const [kind, setKind] = useState<AccountKind>(() => (localStorage.getItem('hh_kind') === 'service' ? 'service' : 'person'))
  const [member, setMember] = useState<LinkedPerson | null>(null)
  const [meTick, setMeTick] = useState(0)

  // What kind of login this is and who they are on the chore chart
  useEffect(() => {
    if (!auth.token) { setMember(null); return }
    axios.get('/api/auth/me', { headers: { Authorization: `Bearer ${auth.token}` } }).then(r => {
      const k: AccountKind = r.data.account_kind === 'service' ? 'service' : 'person'
      setKind(k); setMember(r.data.member ?? null)
      try { localStorage.setItem('hh_kind', k) } catch { /* fine */ }
    }).catch(() => {})
  }, [auth.token, meTick])

  useEffect(() => {
    if (auth.token) axios.defaults.headers.common['Authorization'] = `Bearer ${auth.token}`
    else delete axios.defaults.headers.common['Authorization']
  }, [auth.token])

  // Each start: a fresh token for this device. Brings back a sign-in whose storage was cleared,
  // moves old 7-day sign-ins onto a 6-month device session, keeps the token's expiry current, and
  // through the Cloudflare tunnel signs in from the Cloudflare sign-in.
  useEffect(() => {
    resumeSession().then(r => {
      if (r === null) { clearSession(); setAuth({ token: null, username: null, role: null, mustChange: false }) }
      else if (r !== 'offline') setAuth({ token: r.access_token, username: r.username, role: r.role || 'admin', mustChange: !!r.must_change_password })
      setReady(true)
    })
  }, [])

  function signedIn(data: SignedIn) {
    storeSession(data)
    setAuth({ token: data.access_token, username: data.username, role: data.role || 'admin', mustChange: !!data.must_change_password })
  }

  async function login(username: string, password: string): Promise<PasswordStep> {
    const form = new URLSearchParams()
    form.append('username', username)
    form.append('password', password)
    const { data } = await axios.post('/api/auth/login', form, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      withCredentials: true,
    })
    if (data.mfa_required) return { kind: 'code', mfaToken: data.mfa_token }
    if (data.mfa_setup_required) return { kind: 'setup', mfaToken: data.mfa_token }
    signedIn(data as SignedIn)
    return { kind: 'done', data: data as SignedIn }
  }

  function changedPassword() {
    localStorage.removeItem('hh_must_change')
    setAuth(a => ({ ...a, mustChange: false }))
  }

  function logout() {
    const token = localStorage.getItem('hh_token')
    fetch('/api/auth/logout', {
      method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d?.logout_url) window.location.href = d.logout_url })   // Cloudflare's own sign-out
      .catch(() => {})
    clearSession()
    try { localStorage.removeItem('hh_kind') } catch { /* fine */ }
    setAuth({ token: null, username: null, role: null, mustChange: false })
  }

  return (
    <Ctx.Provider value={{ ...auth, login, signedIn, changedPassword, logout, ready, kind, member,
      refreshMe: () => setMeTick(n => n + 1),
      renamed: (username: string) => {
        try { localStorage.setItem('hh_user', username) } catch { /* fine */ }
        setAuth(a => ({ ...a, username })); setMeTick(n => n + 1)
      },
      isAuthenticated: !!auth.token, isAdmin: (auth.role || 'admin') === 'admin' }}>
      {children}
    </Ctx.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useAuth must be inside AuthProvider')
  return ctx
}
