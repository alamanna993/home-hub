import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Cloud, KeyRound, Link2, MonitorSmartphone, MoreHorizontal, Pencil, Plus, ShieldCheck, ShieldOff, Trash2, UserCog, UserRound } from 'lucide-react'
import { Badge, Button, ConfirmDialog, Dialog, Field, IconButton, Input, Menu, Panel, Select } from './ui'
import { useAuth } from '../hooks/useAuth'
import {
  createUser, deleteUser, dismissPendingEmail, errorText, getFamily, getMySecurity, getPendingEmails, getUsers, linkPendingEmail,
  resetUserPassword, resetUserTwoFactor, setTwoFactorRequired, updateUser, type AppUser, type FamilyMember, type PendingEmail,
} from '../lib/api'
import { timeAgo } from '../lib/utils'

/** Settings → Logins for an admin: everyone's login, their Cloudflare email and 2FA, resets, and new emails
 *  waiting for a login. */
export default function LoginsAdmin() {
  const [users, setUsers] = useState<AppUser[]>([])
  const [pending, setPending] = useState<PendingEmail[]>([])
  const load = () => {
    getUsers().then(setUsers).catch(() => {})
    getPendingEmails().then(setPending).catch(() => setPending([]))
  }
  useEffect(() => { load() }, [])
  return (
    <>
      {pending.length > 0 && <PendingPanel pending={pending} users={users} onChange={load} />}
      <UsersPanel users={users} onChange={load} />
      <RulePanel />
    </>
  )
}

function UsersPanel({ users, onChange }: { users: AppUser[]; onChange: () => void }) {
  const { username: me, refreshMe, renamed } = useAuth()
  const [family, setFamily] = useState<FamilyMember[]>([])
  const [personFor, setPersonFor] = useState<AppUser | null>(null)
  const [renaming, setRenaming] = useState<AppUser | null>(null)
  useEffect(() => { getFamily().then(setFamily).catch(() => {}) }, [])
  const personOf = (u: AppUser) => family.find(m => m.id === u.family_member_id)
  const [form, setForm] = useState({ username: '', password: '', role: 'member', email: '' })
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<AppUser | null>(null)
  const [resetting, setResetting] = useState<AppUser | null>(null)
  const [twoFa, setTwoFa] = useState<AppUser | null>(null)
  const [emailFor, setEmailFor] = useState<AppUser | null>(null)

  async function add() {
    if (!form.username.trim() || form.password.length < 6) { toast.error('Enter a username and a password of at least 6 characters'); return }
    setBusy(true)
    try {
      await createUser({ ...form, email: form.email.trim() || undefined })
      toast.success(`${form.role === 'member' ? 'Member' : 'Admin'} login created`)
      setForm({ username: '', password: '', role: 'member', email: '' }); onChange()
    } catch (e) { toast.error(errorText(e, "Couldn't create that login")) } finally { setBusy(false) }
  }

  async function setRole(u: AppUser, role: 'admin' | 'member') {
    try { await updateUser(u.id, { role }); toast.success(`${u.username} is now ${role === 'admin' ? 'an admin' : 'a member'}`); onChange() }
    catch (e) { toast.error(errorText(e)) }
  }

  return (
    <Panel title="Logins" padded={false}
      description="Members can use everything except Settings. On the home network each person signs in with their password and a code; away from home (through Cloudflare), with their linked Cloudflare email.">
      <ul className="divide-y divide-line border-b border-line">
        {users.map(u => (
          <li key={u.id} className="flex items-center gap-3 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink">
                {u.username}
                <Badge tone={u.role === 'admin' ? 'action' : 'neutral'}>{u.role === 'admin' ? 'Admin' : 'Member'}</Badge>
                {u.two_factor ? <Badge tone="neutral" icon={ShieldCheck}>2FA</Badge> : <Badge tone="warn" icon={ShieldOff}>No 2FA yet</Badge>}
                {u.must_change_password && <Badge tone="warn">Temporary password</Badge>}
                {u.account_kind === 'service' && <Badge tone="neutral" icon={MonitorSmartphone}>Shared screen</Badge>}
              </p>
              <p className="truncate text-xs text-muted">
                {u.account_kind !== 'service' && <>{personOf(u) ? `${personOf(u)!.icon ? personOf(u)!.icon + ' ' : ''}${personOf(u)!.name}` : 'No person linked'} · </>}
                {u.email ? <><Cloud size={11} className="mr-1 inline" aria-hidden />{u.email}</> : 'No Cloudflare email linked'}
              </p>
            </div>
            <Menu label={`More for ${u.username}`} trigger={<IconButton icon={MoreHorizontal} label={`More for ${u.username}`} size="sm" />}
              items={[
                { label: 'Rename…', icon: Pencil, onSelect: () => setRenaming(u) },
                { label: 'Person and account type…', icon: UserRound, onSelect: () => setPersonFor(u) },
                { label: 'Reset password…', icon: KeyRound, onSelect: () => setResetting(u) },
                { label: u.email ? 'Change Cloudflare email…' : 'Link Cloudflare email…', icon: Link2, onSelect: () => setEmailFor(u) },
                { label: 'Reset two-step sign-in…', icon: ShieldOff, disabled: !u.two_factor, onSelect: () => setTwoFa(u) },
                { label: u.role === 'admin' ? 'Make member' : 'Make admin', icon: UserCog, disabled: u.username === 'admin' || u.username === me,
                  onSelect: () => setRole(u, u.role === 'admin' ? 'member' : 'admin') },
                { separator: true },
                { label: 'Delete login…', icon: Trash2, danger: true, disabled: u.username === 'admin' || u.username === me, onSelect: () => setRemoving(u) },
              ]} />
          </li>
        ))}
      </ul>
      <form className="grid gap-3 p-4 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); add() }}>
        <Field label="Username"><Input value={form.username} onChange={e => setForm(f => ({ ...f, username: e.target.value }))} autoComplete="off" /></Field>
        <Field label="Password"><Input type="password" autoComplete="new-password" placeholder="6 or more characters" value={form.password}
          onChange={e => setForm(f => ({ ...f, password: e.target.value }))} /></Field>
        <Field label="Cloudflare email (optional)"><Input type="email" value={form.email} placeholder="name@example.com"
          onChange={e => setForm(f => ({ ...f, email: e.target.value }))} autoComplete="off" /></Field>
        <Field label="Role">
          <Select value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value }))}>
            <option value="member">Member</option><option value="admin">Admin</option>
          </Select>
        </Field>
        <div className="sm:col-span-2"><Button type="submit" variant="primary" icon={Plus} loading={busy}>Add login</Button></div>
      </form>

      <ResetPasswordDialog user={resetting} onClose={() => setResetting(null)} onDone={onChange} />
      <EmailDialog user={emailFor} onClose={() => setEmailFor(null)} onDone={onChange} />
      <RenameDialog user={renaming} person={renaming ? personOf(renaming) : undefined} onClose={() => setRenaming(null)}
        onDone={(newName) => { onChange(); getFamily().then(setFamily).catch(() => {}); if (renaming?.username === me) renamed(newName) }} />
      <PersonDialog user={personFor} users={users} family={family} onClose={() => setPersonFor(null)}
        onDone={() => { onChange(); if (personFor?.username === me) refreshMe() }} />
      <ConfirmDialog open={!!twoFa} onClose={() => setTwoFa(null)} title={`Reset two-step sign-in for ${twoFa?.username}?`}
        description="For a lost or replaced phone. Their authenticator key and recovery codes stop working, their devices are signed out, and they set it up again the next time they sign in on the home network."
        confirmLabel="Reset two-step sign-in"
        onConfirm={async () => {
          try { await resetUserTwoFactor(twoFa!.id); toast.success(`${twoFa!.username} will set it up again at their next sign-in`); onChange() }
          catch (e) { toast.error(errorText(e)) }
        }} />
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} title={`Delete the login “${removing?.username}”?`}
        description="They won't be able to sign in. Their private food diary goes with it. To get them back in after a forgotten password, use Reset password instead."
        confirmLabel="Delete login"
        onConfirm={async () => {
          try { await deleteUser(removing!.id); toast.success('Login deleted'); onChange() } catch (e) { toast.error(errorText(e)) }
        }} />
    </Panel>
  )
}

function ResetPasswordDialog({ user, onClose, onDone }: { user: AppUser | null; onClose: () => void; onDone: () => void }) {
  const [pw, setPw] = useState('')
  const [mustChange, setMustChange] = useState(true)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setPw(''); setMustChange(true) }, [user])

  async function save() {
    setBusy(true)
    try {
      await resetUserPassword(user!.id, pw, mustChange)
      toast.success(`New password set for ${user!.username}. Their devices are signed out.`)
      onDone(); onClose()
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }

  return (
    <Dialog open={!!user} onClose={onClose} title={`Reset ${user?.username}'s password`}
      description="Their devices are signed out. Their two-step sign-in stays as it is."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={pw.length < 6} onClick={save}>Set password</Button></>}>
      <div className="space-y-3">
        <Field label="New password" hint="6 or more characters. Tell them in person or by text.">
          <Input type="text" value={pw} onChange={e => setPw(e.target.value)} autoComplete="off" autoFocus />
        </Field>
        <label className="flex items-center gap-2.5 text-sm text-ink">
          <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--action))]" checked={mustChange} onChange={e => setMustChange(e.target.checked)} />
          They choose their own password when they next sign in
        </label>
      </div>
    </Dialog>
  )
}

/** An admin renames a login: the name HomeHub shows (their person) and the login name they sign in with. */
function RenameDialog({ user, person, onClose, onDone }: {
  user: AppUser | null; person?: FamilyMember; onClose: () => void; onDone: (username: string) => void
}) {
  const [shown, setShown] = useState('')
  const [login, setLogin] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setShown(person?.name ?? ''); setLogin(user?.username ?? '') }, [user, person])
  const service = user?.account_kind === 'service'
  const shownChanged = !service && shown.trim() !== '' && shown.trim() !== (person?.name ?? '')
  const loginChanged = login.trim() !== '' && login.trim() !== (user?.username ?? '')

  async function save() {
    setBusy(true)
    try {
      const r = await updateUser(user!.id, { ...(shownChanged ? { display_name: shown.trim() } : {}), ...(loginChanged ? { username: login.trim() } : {}) })
      toast.success('Saved'); onDone(r.username); onClose()
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!user} onClose={onClose} title={`Rename ${user?.username}`}
      description="Their devices stay signed in. Chores and calendar events follow the new name."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!shownChanged && !loginChanged} onClick={save}>Save</Button></>}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); save() }}>
        {!service && (
          <Field label="Name HomeHub shows" hint={person ? 'Their person on the chore chart.' : "They aren't on the chore chart yet: this adds them."}>
            <Input value={shown} onChange={e => setShown(e.target.value)} maxLength={100} placeholder="e.g. Maria" />
          </Field>
        )}
        <Field label="Login name" hint={user?.username === 'admin' ? "The 'admin' login keeps its name: the chat bots act as it." : 'What they type to sign in at home. No spaces.'}>
          <Input value={login} onChange={e => setLogin(e.target.value)} maxLength={40} autoCapitalize="none" spellCheck={false}
            disabled={user?.username === 'admin'} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

/** Which chore-chart person a login is, and whether it's a person or a shared screen (no diary, family view). */
function PersonDialog({ user, users, family, onClose, onDone }: {
  user: AppUser | null; users: AppUser[]; family: FamilyMember[]; onClose: () => void; onDone: () => void
}) {
  const [member, setMember] = useState('')
  const [kind, setKind] = useState<'person' | 'service'>('person')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setMember(user?.family_member_id ? String(user.family_member_id) : '')
    setKind(user?.account_kind === 'service' ? 'service' : 'person')
  }, [user])
  const takenBy = (id: number) => users.find(u => u.family_member_id === id && u.id !== user?.id)

  async function save() {
    setBusy(true)
    try {
      await updateUser(user!.id, { account_kind: kind, family_member_id: kind === 'service' || !member ? null : Number(member) })
      toast.success('Saved'); onDone(); onClose()
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!user} onClose={onClose} title={`${user?.username}: person and account type`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Account type" hint={kind === 'service'
          ? 'A shared screen, like the kitchen tablet: opens on the family page, with no food diary, workouts or personal calendars.'
          : 'A person: their own Me page, food diary, workouts and calendars.'}>
          <Select value={kind} onChange={e => setKind(e.target.value as 'person' | 'service')}>
            <option value="person">Person</option>
            <option value="service">Shared screen (no personal data)</option>
          </Select>
        </Field>
        {kind === 'person' && (
          <Field label="Person on the chore chart" hint="Their chores and the family events they're in show on their Me page.">
            <Select value={member} onChange={e => setMember(e.target.value)}>
              <option value="">Nobody yet</option>
              {family.map(m => {
                const t = takenBy(m.id)
                return <option key={m.id} value={m.id} disabled={!!t}>{m.icon ? `${m.icon} ` : ''}{m.name}{t ? ` (${t.username})` : ''}</option>
              })}
            </Select>
          </Field>
        )}
      </div>
    </Dialog>
  )
}

function EmailDialog({ user, onClose, onDone }: { user: AppUser | null; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setEmail(user?.email || '') }, [user])

  async function save(value: string) {
    setBusy(true)
    try {
      await updateUser(user!.id, { email: value })
      toast.success(value ? `${user!.username} now signs in through Cloudflare as ${value}` : 'Cloudflare email unlinked')
      onDone(); onClose()
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }

  return (
    <Dialog open={!!user} onClose={onClose} title={`Cloudflare email for ${user?.username}`}
      description="The email they use at Cloudflare's sign-in when they open HomeHub away from home. Through there, it signs them straight into this login."
      footer={<>
        {user?.email && <Button variant="ghost" className="mr-auto text-danger" onClick={() => save('')}>Unlink</Button>}
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!email.includes('@')} onClick={() => save(email.trim())}>Save</Button>
      </>}>
      <Field label="Email"><Input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" autoFocus /></Field>
    </Dialog>
  )
}

function PendingPanel({ pending, users, onChange }: { pending: PendingEmail[]; users: AppUser[]; onChange: () => void }) {
  const [choice, setChoice] = useState<Record<string, string>>({})
  const free = users.filter(u => !u.email)

  async function link(email: string) {
    const id = Number(choice[email])
    if (!id) { toast.error('Pick a login first'); return }
    try {
      const r = await linkPendingEmail(email, id)
      toast.success(`${email} now signs in as ${r.username}`); onChange()
    } catch (e) { toast.error(errorText(e)) }
  }

  return (
    <Panel title="Waiting for a login" padded={false}
      description="These people got through the Cloudflare sign-in but aren't linked to a HomeHub login yet. Link each one to a login (make one first under Logins if needed).">
      <ul className="divide-y divide-line">
        {pending.map(p => (
          <li key={p.email} className="flex flex-wrap items-center gap-2 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-ink">{p.email}</p>
              <p className="text-xs text-muted">last tried {timeAgo(p.last_seen)}</p>
            </div>
            <Select value={choice[p.email] || ''} onChange={e => setChoice(c => ({ ...c, [p.email]: e.target.value }))} className="w-40" aria-label={`Login for ${p.email}`}>
              <option value="">Link to…</option>
              {free.map(u => <option key={u.id} value={u.id}>{u.username}</option>)}
            </Select>
            <Button size="sm" variant="primary" icon={Link2} onClick={() => link(p.email)}>Link</Button>
            <IconButton icon={Trash2} size="sm" label={`Dismiss ${p.email}`}
              onClick={async () => { try { await dismissPendingEmail(p.email); onChange() } catch (e) { toast.error(errorText(e)) } }} />
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function RulePanel() {
  const [required, setRequired] = useState<boolean | null>(null)
  const [confirmOff, setConfirmOff] = useState(false)
  useEffect(() => { getMySecurity().then(s => setRequired(s.required)).catch(() => {}) }, [])

  async function set(v: boolean) {
    try { await setTwoFactorRequired(v); setRequired(v); toast.success(v ? 'Two-step sign-in is required on the home network' : 'Two-step sign-in is optional now') }
    catch (e) { toast.error(errorText(e)) }
  }

  if (required === null) return null
  return (
    <Panel title="Home-network sign-in">
      <label className="flex items-start gap-2.5 text-sm text-ink">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[rgb(var(--action))]" checked={required}
          onChange={e => (e.target.checked ? set(true) : setConfirmOff(true))} />
        <span>
          Require a code from an authenticator app
          <span className="mt-0.5 block text-ui text-muted">Recommended. Everyone without it sets it up the next time they sign in on the home network. Works without internet.</span>
        </span>
      </label>
      <ConfirmDialog open={confirmOff} onClose={() => setConfirmOff(false)} title="Make the code optional?"
        description="Anyone on your home network with someone's password could then sign in as them." confirmLabel="Make it optional"
        onConfirm={() => set(false)} />
    </Panel>
  )
}
