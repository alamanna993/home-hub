import axios from 'axios'

/** What the server returns when a device is signed in */
export interface SignedIn {
  access_token: string; username: string; role?: string
  /** An admin set a temporary password: pick your own before anything else */
  must_change_password?: boolean
  /** Shown once, right after setting up two-step sign-in */
  recovery_codes?: string[]
  recovery_codes_left?: number
}

export function storeSession(data: SignedIn) {
  localStorage.setItem('hh_token', data.access_token)
  localStorage.setItem('hh_user', data.username)
  localStorage.setItem('hh_role', data.role || 'admin')
  if (data.must_change_password) localStorage.setItem('hh_must_change', '1')
  else localStorage.removeItem('hh_must_change')
  axios.defaults.headers.common['Authorization'] = `Bearer ${data.access_token}`
}

export function clearSession() {
  localStorage.removeItem('hh_token')
  localStorage.removeItem('hh_user')
  localStorage.removeItem('hh_role')
  localStorage.removeItem('hh_must_change')
  delete axios.defaults.headers.common['Authorization']
}

let inFlight: Promise<SignedIn | null | 'offline'> | null = null

/** Ask the server for a fresh token for this device (its session cookie, the stored token, or through
 *  the Cloudflare tunnel the Cloudflare sign-in). null = signed out (or a Cloudflare email nobody linked yet);
 *  'offline' = the server couldn't be reached, so keep what we have.
 *  Uses fetch, not axios, so the 401 handler can call it without looping. */
export function resumeSession(): Promise<SignedIn | null | 'offline'> {
  if (inFlight) return inFlight
  const token = localStorage.getItem('hh_token')
  inFlight = fetch('/api/auth/resume', {
    method: 'POST',
    credentials: 'same-origin',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
    .then(async r => {
      if (r.ok) {
        const data = (await r.json()) as SignedIn
        storeSession(data)
        return data
      }
      return r.status === 401 || r.status === 403 ? null : 'offline' as const
    })
    .catch(() => 'offline' as const)
    .finally(() => { setTimeout(() => { inFlight = null }, 0) })
  return inFlight
}

/** How this device signs in: through Cloudflare (from the internet) or on the home network */
export interface SignInMode {
  mode: 'cloudflare' | 'local'
  email?: string | null; linked?: boolean; username?: string | null; logout_url?: string
  two_factor_required?: boolean
}
export const getSignInMode = (): Promise<SignInMode | null> =>
  fetch('/api/auth/mode', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).catch(() => null)
