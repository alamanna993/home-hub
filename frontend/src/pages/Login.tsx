import { useEffect, useState, FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import axios from 'axios'
import { Eye, EyeOff, ShieldCheck } from 'lucide-react'
import { useAuth } from '../hooks/useAuth'
import { Button, Field, IconButton, Input } from '../components/ui'
import { HomeHubMark } from '../components/EmeraldMark'
import RecoveryCodes from '../components/RecoveryCodes'
import { errorText } from '../lib/api'
import { getSignInMode, resumeSession, type SignedIn, type SignInMode } from '../lib/session'

type Step =
  | { kind: 'checking' }
  | { kind: 'password' }
  | { kind: 'code'; mfaToken: string }
  | { kind: 'setup'; mfaToken: string }
  | { kind: 'codes'; data: SignedIn }
  | { kind: 'change' }
  | { kind: 'cloudflare'; mode: SignInMode }

const detail = (err: unknown, fallback: string) => {
  const d = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof d === 'string' ? d : fallback
}

/** Signing in. Through the Cloudflare tunnel the Cloudflare sign-in does it; on the home network it's a password and
 *  then a code from an authenticator app (set up here the first time). */
export default function Login() {
  const { isAuthenticated, ready, mustChange, signedIn } = useAuth()
  const navigate = useNavigate()
  const [step, setStep] = useState<Step>({ kind: 'checking' })
  const [password, setPassword] = useState('')   // kept for the "choose a new password" step

  useEffect(() => {
    if (mustChange && isAuthenticated) { setStep({ kind: 'change' }); return }
    getSignInMode().then(async m => {
      if (m?.mode === 'cloudflare') {
        if (m.linked) {   // the Cloudflare sign-in is the HomeHub sign-in
          const r = await resumeSession()
          if (r && r !== 'offline') { signedIn(r); navigate('/', { replace: true }); return }
        }
        setStep({ kind: 'cloudflare', mode: m })
      } else setStep({ kind: 'password' })
    })
  }, [])   // eslint-disable-line react-hooks/exhaustive-deps

  function finish(data: SignedIn) {
    signedIn(data)
    if (data.recovery_codes?.length) { setStep({ kind: 'codes', data }); return }
    if (data.must_change_password) { setStep({ kind: 'change' }); return }
    navigate('/', { replace: true })
  }

  // Already signed in on this device (for example brought back from its cookie)
  if (ready && isAuthenticated && !mustChange && step.kind !== 'codes' && step.kind !== 'change') return <Navigate to="/" replace />

  return (
    <div className="flex min-h-app items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <HomeHubMark size={36} />
          <div>
            <h1 className="text-xl font-semibold text-ink">HomeHub</h1>
            <p className="text-ui text-muted">Sign in to your family's home</p>
          </div>
        </div>
        <div className="rounded-panel border border-line bg-surface p-6">
          {step.kind === 'checking' && <p className="text-sm text-muted">One moment…</p>}
          {step.kind === 'password' && (
            <PasswordStep onNext={(s, pw) => {
              setPassword(pw)
              if (s.kind === 'done') finish(s.data)
              else setStep(s.kind === 'code' ? { kind: 'code', mfaToken: s.mfaToken } : { kind: 'setup', mfaToken: s.mfaToken })
            }} />
          )}
          {step.kind === 'code' && <CodeStep mfaToken={step.mfaToken} onDone={finish} onRestart={() => setStep({ kind: 'password' })} />}
          {step.kind === 'setup' && <SetupStep mfaToken={step.mfaToken} onDone={finish} onRestart={() => setStep({ kind: 'password' })} />}
          {step.kind === 'codes' && (
            <RecoveryCodes codes={step.data.recovery_codes!} onDone={() => (step.data.must_change_password ? setStep({ kind: 'change' }) : navigate('/', { replace: true }))} />
          )}
          {step.kind === 'change' && <ChangeStep current={password} onDone={() => navigate('/', { replace: true })} />}
          {step.kind === 'cloudflare' && <CloudflareStep mode={step.mode} />}
        </div>
        {step.kind === 'password' && (
          <p className="mt-4 text-ui text-muted">
            First time here? Sign in with admin and the password admin, and setup walks you through the rest.
          </p>
        )}
      </div>
    </div>
  )
}

function PasswordStep({ onNext }: { onNext: (s: Awaited<ReturnType<ReturnType<typeof useAuth>['login']>>, password: string) => void }) {
  const { login } = useAuth()
  const [username, setUsername] = useState(localStorage.getItem('hh_last_user') || 'admin')
  const [password, setPassword] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!password) return
    setLoading(true); setError(null)
    try {
      const s = await login(username, password)
      try { localStorage.setItem('hh_last_user', username) } catch { /* fine */ }
      onNext(s, password)
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      setError(status === 429 ? 'Too many wrong tries. Wait a few minutes, then try again.'
        : status === 403 ? detail(err, 'Sign in through Cloudflare on this address.')
          : 'That username and password don’t match. Check them and try again.')
    } finally { setLoading(false) }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Username">
        <Input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" />
      </Field>
      <Field label="Password" error={error}>
        <div className="relative">
          <Input type={showPw ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
            autoComplete="current-password" className="pr-10" autoFocus aria-label="Password" />
          <IconButton icon={showPw ? EyeOff : Eye} label={showPw ? 'Hide password' : 'Show password'} size="sm"
            onClick={() => setShowPw(v => !v)} className="absolute right-0.5 top-1/2 -translate-y-1/2" />
        </div>
      </Field>
      <Button type="submit" variant="primary" loading={loading} disabled={!password} className="w-full">Continue</Button>
      <p className="text-center text-xs text-muted">You'll stay signed in on this device for 6 months.</p>
    </form>
  )
}

function CodeStep({ mfaToken, onDone, onRestart }: { mfaToken: string; onDone: (d: SignedIn) => void; onRestart: () => void }) {
  const [code, setCode] = useState('')
  const [recovery, setRecovery] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expired, setExpired] = useState(false)

  async function submit(e?: FormEvent) {
    e?.preventDefault()
    if (!code.trim()) return
    setBusy(true); setError(null)
    try {
      const { data } = await axios.post<SignedIn>('/api/auth/login/mfa', { mfa_token: mfaToken, code }, { withCredentials: true })
      onDone(data)
    } catch (err) {
      const msg = detail(err, "That code isn't right.")
      setError(msg); setCode('')
      if (/password again/i.test(msg)) setExpired(true)
    } finally { setBusy(false) }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex items-start gap-3">
        <ShieldCheck size={22} className="mt-0.5 shrink-0 text-action" aria-hidden />
        <div>
          <h2 className="font-semibold text-ink">{recovery ? 'Use a recovery code' : 'Enter your code'}</h2>
          <p className="text-ui text-muted">{recovery ? 'One of the codes you saved when you set this up. Each works once.' : 'Open your authenticator app and type the 6-digit code for HomeHub.'}</p>
        </div>
      </div>
      <Field label={recovery ? 'Recovery code' : '6-digit code'} error={error}>
        {recovery ? (
          <Input value={code} onChange={e => setCode(e.target.value)} placeholder="abcd-efgh" autoComplete="off" autoCapitalize="none" autoFocus />
        ) : (
          <Input value={code} onChange={e => { const v = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(v) }}
            inputMode="numeric" autoComplete="one-time-code" placeholder="123456" autoFocus className="tnum text-lg tracking-[0.3em]" />
        )}
      </Field>
      {expired ? (
        <Button variant="primary" className="w-full" onClick={onRestart}>Enter password again</Button>
      ) : (
        <Button type="submit" variant="primary" loading={busy} disabled={recovery ? code.trim().length < 8 : code.length !== 6} className="w-full">Sign in</Button>
      )}
      <div className="flex justify-between text-ui">
        <button type="button" className="text-action hover:underline" onClick={() => { setRecovery(r => !r); setCode(''); setError(null) }}>
          {recovery ? 'Use the authenticator app' : 'Lost your phone? Use a recovery code'}
        </button>
        <button type="button" className="text-muted hover:underline" onClick={onRestart}>Back</button>
      </div>
    </form>
  )
}

function SetupStep({ mfaToken, onDone, onRestart }: { mfaToken: string; onDone: (d: SignedIn) => void; onRestart: () => void }) {
  const [setup, setSetup] = useState<{ qr_svg: string; secret: string; otpauth_uri: string } | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    axios.post('/api/auth/mfa/setup/start', { mfa_token: mfaToken }).then(r => setSetup(r.data))
      .catch(e => setError(detail(e, "Couldn't start setting this up.")))
  }, [mfaToken])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const { data } = await axios.post<SignedIn>('/api/auth/mfa/setup/confirm', { mfa_token: mfaToken, code }, { withCredentials: true })
      onDone(data)
    } catch (err) { setError(detail(err, "That code isn't right.")); setCode('') } finally { setBusy(false) }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex items-start gap-3">
        <ShieldCheck size={22} className="mt-0.5 shrink-0 text-action" aria-hidden />
        <div>
          <h2 className="font-semibold text-ink">Set up two-step sign-in</h2>
          <p className="text-ui text-muted">
            On the home network HomeHub asks for a code from your phone too. It works without internet.
          </p>
        </div>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-ui text-ink">
        <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…).</li>
        <li>Add an account by scanning this code, or type the key below.</li>
        <li>Enter the 6-digit code it shows.</li>
      </ol>
      {setup ? (
        <>
          <div className="flex justify-center">
            <img src={`data:image/svg+xml;utf8,${encodeURIComponent(setup.qr_svg)}`} alt="QR code to add HomeHub to your authenticator app"
              className="h-48 w-48 rounded-control bg-white p-1" />
          </div>
          <div className="rounded-control bg-ink/[0.05] px-3 py-2 text-center">
            <p className="text-xs text-muted">Or type this key</p>
            <p className="tnum select-all font-mono text-sm font-semibold tracking-wider text-ink">
              {setup.secret.split(' ').map((g, i) => <span key={i} className="inline-block whitespace-nowrap pr-[0.6em] last:pr-0">{g}</span>)}
            </p>
          </div>
          <a href={setup.otpauth_uri} className="block text-center text-ui text-action hover:underline">On this phone? Open it in your authenticator app</a>
        </>
      ) : !error && <p className="text-sm text-muted">Making your key…</p>}
      <Field label="6-digit code from the app" error={error}>
        <Input value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric"
          autoComplete="one-time-code" placeholder="123456" className="tnum text-lg tracking-[0.3em]" />
      </Field>
      <Button type="submit" variant="primary" loading={busy} disabled={code.length !== 6 || !setup} className="w-full">Turn on and sign in</Button>
      <button type="button" className="block w-full text-center text-ui text-muted hover:underline" onClick={onRestart}>Back</button>
    </form>
  )
}

function ChangeStep({ current, onDone }: { current: string; onDone: () => void }) {
  const { changedPassword } = useAuth()
  const [cur, setCur] = useState(current)
  const [pw, setPw] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mismatch = again && pw !== again ? "The new passwords don't match" : null

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (pw.length < 6) { setError('Use at least 6 characters'); return }
    setBusy(true); setError(null)
    try {
      await axios.post('/api/auth/change-password', { current_password: cur, new_password: pw })
      changedPassword(); onDone()
    } catch (err) { setError(errorText(err, "Couldn't change the password")) } finally { setBusy(false) }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <h2 className="font-semibold text-ink">Choose your own password</h2>
        <p className="text-ui text-muted">An admin gave you a temporary password. Pick a new one to carry on.</p>
      </div>
      {!current && <Field label="Temporary password"><Input type="password" value={cur} onChange={e => setCur(e.target.value)} autoComplete="current-password" /></Field>}
      <Field label="New password"><Input type="password" value={pw} onChange={e => setPw(e.target.value)} autoComplete="new-password" autoFocus /></Field>
      <Field label="New password again" error={mismatch || error}><Input type="password" value={again} onChange={e => setAgain(e.target.value)} autoComplete="new-password" /></Field>
      <Button type="submit" variant="primary" loading={busy} disabled={!cur || !pw || !again || !!mismatch} className="w-full">Save and continue</Button>
    </form>
  )
}

function CloudflareStep({ mode }: { mode: SignInMode }) {
  if (mode.linked) {
    return (
      <div className="space-y-3">
        <h2 className="font-semibold text-ink">Signing you in…</h2>
        <p className="text-ui text-muted">Signed in to Cloudflare as {mode.email}. If this doesn't finish, reload the page.</p>
        <Button className="w-full" onClick={() => window.location.reload()}>Reload</Button>
      </div>
    )
  }
  return (
    <div className="space-y-3">
      <h2 className="font-semibold text-ink">Waiting for an admin</h2>
      <p className="text-ui text-muted">
        You're signed in to Cloudflare as <span className="font-medium text-ink">{mode.email || 'an unknown email'}</span>, but that
        email isn't linked to a HomeHub login yet. Ask an admin to link it in Settings → Logins, then reload this page.
      </p>
      <Button variant="primary" className="w-full" onClick={() => window.location.reload()}>Reload</Button>
      {mode.logout_url && <a href={mode.logout_url} className="block text-center text-ui text-muted hover:underline">Use a different email</a>}
    </div>
  )
}
