import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import axios from 'axios'
import toast from 'react-hot-toast'
import { KeyRound, MonitorSmartphone, ShieldCheck, ShieldAlert } from 'lucide-react'
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, Panel } from './ui'
import { useAuth } from '../hooks/useAuth'
import { errorText, getDevices, getMySecurity, newRecoveryCodes, renameMe, signOutDevice, type MySecurity, type SignedInDevice } from '../lib/api'
import { timeAgo } from '../lib/utils'
import RecoveryCodes from './RecoveryCodes'

/** Signed-in devices: everyone's for an admin, your own otherwise */
export function DevicesPanel() {
  const { logout } = useAuth()
  const navigate = useNavigate()
  const [devices, setDevices] = useState<SignedInDevice[] | null>(null)
  const [removing, setRemoving] = useState<SignedInDevice | null>(null)

  const load = () => getDevices().then(setDevices).catch(() => setDevices([]))
  useEffect(() => { load() }, [])

  async function signOut(d: SignedInDevice) {
    try {
      await signOutDevice(d.id)
      if (d.current) { logout(); navigate('/login', { replace: true }); return }
      toast.success(`Signed out ${d.device || 'that device'}`)
      load()
    } catch (e) { toast.error(errorText(e)) }
  }

  return (
    <Panel title="Signed-in devices" padded={false}
      description="A device stays signed in until it goes 6 months without being used. Sign one out if it's lost or no longer yours. Away from home, Cloudflare's sign-in lets a linked email back in: to shut someone out there, unlink their Cloudflare email in Settings → Logins.">
      {devices === null ? (
        <p className="px-4 py-3 text-sm text-muted">Loading…</p>
      ) : devices.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">
          No devices yet. Each phone, tablet and computer shows up here the next time it opens HomeHub.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {devices.map(d => (
            <li key={d.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
              <MonitorSmartphone size={20} aria-hidden className="shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 truncate text-sm font-medium text-ink">
                  {d.device || 'Unknown device'}
                  {d.current && <Badge tone="action">This device</Badge>}
                </p>
                <p className="truncate text-xs text-muted">{d.username} · last used {timeAgo(d.last_used_at)}</p>
              </div>
              <Button size="sm" onClick={() => setRemoving(d)}>Sign out</Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)}
        title={removing?.current ? 'Sign out this device?' : `Sign out ${removing?.device || 'this device'}?`}
        description={removing?.current ? 'You will need to sign in again here.' : `${removing?.username} will need to sign in again on it.`}
        confirmLabel="Sign out"
        onConfirm={() => signOut(removing!)} />
    </Panel>
  )
}

/** Your name: what HomeHub shows (your person on the chore chart) and the login name you sign in with */
export function NamePanel() {
  const { username, member, kind, renamed, refreshMe } = useAuth()
  const [shown, setShown] = useState('')
  const [login, setLogin] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setShown(member?.name ?? '') }, [member?.name])
  useEffect(() => { setLogin(username ?? '') }, [username])
  const shownChanged = kind !== 'service' && shown.trim() !== '' && shown.trim() !== (member?.name ?? '')
  const loginChanged = login.trim() !== '' && login.trim() !== (username ?? '')

  async function save() {
    setBusy(true)
    try {
      const r = await renameMe({ ...(shownChanged ? { display_name: shown.trim() } : {}), ...(loginChanged ? { username: login.trim() } : {}) })
      if (loginChanged) renamed(r.username); else refreshMe()
      toast.success(loginChanged ? `Saved. Sign in as ${r.username} from now on.` : 'Name saved')
    } catch (e) { toast.error(errorText(e, "Couldn't change the name")) } finally { setBusy(false) }
  }
  return (
    <Panel title="Your name" description="Your name is what HomeHub shows: on your Me page, the chore chart and the calendar. Your login name is what you type to sign in at home.">
      <form className="grid gap-3 sm:grid-cols-2 sm:items-start" onSubmit={e => { e.preventDefault(); save() }}>
        {kind !== 'service' && (
          <Field label="Your name" hint={member ? undefined : "You'll be added to the chore chart with this name."}>
            <Input value={shown} onChange={e => setShown(e.target.value)} maxLength={100} autoComplete="name" placeholder="e.g. Maria" />
          </Field>
        )}
        <Field label="Login name" hint={username === 'admin' ? "The 'admin' login keeps its name: the chat bots act as it." : 'Letters and numbers; no spaces. This phone stays signed in.'}>
          <Input value={login} onChange={e => setLogin(e.target.value)} maxLength={40} autoComplete="username" autoCapitalize="none"
            spellCheck={false} disabled={username === 'admin'} />
        </Field>
        <div className="sm:col-span-2">
          <Button type="submit" variant="primary" loading={busy} disabled={!shownChanged && !loginChanged}>Save</Button>
        </div>
      </form>
    </Panel>
  )
}

export function PasswordPanel() {
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' })
  const [busy, setBusy] = useState(false)
  const mismatch = pw.confirm && pw.next !== pw.confirm ? "The new passwords don't match" : null

  async function change() {
    if (pw.next.length < 6) { toast.error('Use at least 6 characters'); return }
    setBusy(true)
    try {
      await axios.post('/api/auth/change-password', { current_password: pw.current, new_password: pw.next })
      toast.success('Password changed. Your other devices are signed out.'); setPw({ current: '', next: '', confirm: '' })
    } catch (e) { toast.error(errorText(e, "Couldn't change the password")) } finally { setBusy(false) }
  }

  return (
    <Panel title="Your password" description="Used when signing in on the home network.">
      <form className="grid gap-3 sm:grid-cols-3 sm:items-start" onSubmit={e => { e.preventDefault(); change() }}>
        <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.current} onChange={e => setPw(p => ({ ...p, current: e.target.value }))} /></Field>
        <Field label="New password"><Input type="password" autoComplete="new-password" value={pw.next} onChange={e => setPw(p => ({ ...p, next: e.target.value }))} /></Field>
        <Field label="Confirm new password" error={mismatch}><Input type="password" autoComplete="new-password" value={pw.confirm} onChange={e => setPw(p => ({ ...p, confirm: e.target.value }))} /></Field>
        <div className="sm:col-span-3">
          <Button type="submit" variant="primary" loading={busy} disabled={!pw.current || !pw.next || !pw.confirm || !!mismatch}>Change password</Button>
        </div>
      </form>
    </Panel>
  )
}

/** Your two-step sign-in: whether it's on, recovery codes left, new codes; and the Cloudflare email linked to you */
export function TwoFactorPanel() {
  const [sec, setSec] = useState<MySecurity | null>(null)
  const [asking, setAsking] = useState(false)
  const [password, setPassword] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)

  const load = () => getMySecurity().then(setSec).catch(() => setSec(null))
  useEffect(() => { load() }, [])

  async function makeCodes() {
    setBusy(true)
    try { setCodes(await newRecoveryCodes(password)); setAsking(false); setPassword(''); load() }
    catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }

  if (!sec) return null
  return (
    <Panel title="Two-step sign-in" description="On the home network, signing in needs your password and a code from your phone. Away from home (through Cloudflare), your Cloudflare sign-in is used instead.">
      <div className="space-y-3">
        <p className="flex items-center gap-2 text-sm text-ink">
          {sec.two_factor ? <ShieldCheck size={18} className="text-action" aria-hidden /> : <ShieldAlert size={18} className="text-warn" aria-hidden />}
          {sec.two_factor ? 'On' : sec.required ? "Not set up yet: you'll set it up the next time you sign in on the home network" : 'Off'}
        </p>
        {sec.two_factor && (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-ui text-muted">{sec.recovery_codes_left} of 8 recovery codes left.</p>
            <Button size="sm" icon={KeyRound} onClick={() => setAsking(true)}>New recovery codes</Button>
          </div>
        )}
        <p className="text-ui text-muted">
          Cloudflare email: {sec.email ? <span className="font-medium text-ink">{sec.email}</span> : 'not linked (an admin links it in Settings → Logins)'}
        </p>
        <p className="text-xs text-muted">Lost your phone? Sign in with a recovery code, or ask an admin to reset your two-step sign-in.</p>
      </div>
      <Dialog open={asking} onClose={() => setAsking(false)} title="New recovery codes"
        description="Your old recovery codes stop working. Enter your password to continue."
        footer={<><Button variant="ghost" onClick={() => setAsking(false)}>Cancel</Button><Button variant="primary" loading={busy} disabled={!password} onClick={makeCodes}>Make new codes</Button></>}>
        <Field label="Password"><Input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" autoFocus /></Field>
      </Dialog>
      <Dialog open={!!codes} onClose={() => setCodes(null)} title="Your new recovery codes">
        {codes && <RecoveryCodes codes={codes} onDone={() => setCodes(null)} doneLabel="Done" />}
      </Dialog>
    </Panel>
  )
}
