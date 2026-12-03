import { useEffect, useState, type FormEvent } from 'react'
import toast from 'react-hot-toast'
import { AlertTriangle, CalendarPlus, Check, ChevronDown, RefreshCw, Trash2 } from 'lucide-react'
import {
  addMyCalendar, editMyCalendar, errorText, getMyCalendars, removeMyCalendar, testMyCalendar, type MyCalendar,
} from '../lib/api'
import { Button, ConfirmDialog, Field, IconButton, Input, Panel } from './ui'
import { cn } from '../lib/utils'

const COLORS = ['#2563eb', '#db2777', '#16a34a', '#ea580c', '#7c3aed', '#0891b2']

const HOW = [
  { name: 'Google Calendar', steps: [
    'On a computer, open calendar.google.com.',
    'Settings (the gear) → under "Settings for my calendars" pick your calendar.',
    'Scroll to "Integrate calendar" and copy "Secret address in iCal format".',
  ] },
  { name: 'iPhone (iCloud)', steps: [
    'Open the Calendar app and tap Calendars at the bottom.',
    'Tap the ⓘ next to your calendar and turn on "Public Calendar".',
    'Tap "Share Link…" and copy it (it starts with webcal://).',
  ] },
  { name: 'Outlook', steps: [
    'Open outlook.com (or Outlook on the web) → Settings → Calendar → Shared calendars.',
    'Under "Publish a calendar", pick your calendar and "Can view all details", then Publish.',
    'Copy the ICS link.',
  ] },
]

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Your own calendars, by their secret iCal link. Only you see them unless you share one with the family. */
export default function MyCalendars() {
  const [list, setList] = useState<MyCalendar[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [color, setColor] = useState(COLORS[0])
  const [share, setShare] = useState(false)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<MyCalendar | null>(null)

  const load = () => getMyCalendars().then(setList).catch(() => setList([]))
  useEffect(() => { load() }, [])
  useEffect(() => { if (window.location.hash === '#calendars') document.getElementById('calendars')?.scrollIntoView() }, [list])

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!name.trim() || !url.trim()) return
    setBusy(true)
    try {
      const c = await addMyCalendar({ name: name.trim(), url: url.trim(), color, share_with_family: share })
      toast.success(`${c.name} added: ${c.events_ahead ?? 0} events in the next two months`)
      setName(''); setUrl(''); setShare(false); setAdding(false); load()
    } catch (err) { toast.error(errorText(err, "Couldn't add that calendar")) } finally { setBusy(false) }
  }
  async function test(c: MyCalendar) {
    try {
      const r = await testMyCalendar(c.id)
      if (r.error) toast.error(r.error); else toast.success(`${c.name} works: ${r.events_ahead ?? 0} events ahead`)
      load()
    } catch (err) { toast.error(errorText(err)) }
  }
  async function toggleShare(c: MyCalendar) {
    try { await editMyCalendar(c.id, { share_with_family: !c.share_with_family }); load() } catch (err) { toast.error(errorText(err)) }
  }

  return (
    <Panel title={<span id="calendars">My calendars</span>}
      description="Your Google, iPhone or Outlook calendar on your Me page and for Emerald. Only you see them unless you share one with the family.">
      <div className="space-y-3">
        {list === null ? null : list.length === 0 && !adding ? (
          <p className="text-base text-muted">None yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.map(c => (
              <li key={c.id} className="py-3">
                <div className="flex items-center gap-3">
                  <span className="h-4 w-4 shrink-0 rounded-full" style={{ background: c.color || COLORS[0] }} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-base font-medium text-ink">{c.name}</span>
                    {c.last_error
                      ? <span className="flex items-start gap-1 text-sm text-danger"><AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />{c.last_error}</span>
                      : <span className="block truncate text-sm text-muted">{c.last_ok_at ? `Updated ${when(c.last_ok_at)}` : 'Not read yet'} · link …{c.link_ends}</span>}
                  </span>
                  <IconButton icon={RefreshCw} label={`Check ${c.name} now`} size="sm" onClick={() => test(c)} />
                  <IconButton icon={Trash2} label={`Remove ${c.name}`} size="sm" onClick={() => setRemoving(c)} />
                </div>
                <label className="ml-7 flex min-h-11 items-center gap-2 text-base text-ink">
                  <input type="checkbox" checked={c.share_with_family} onChange={() => toggleShare(c)} className="h-5 w-5 shrink-0 accent-[rgb(var(--action))]" />
                  Show on the family calendar
                </label>
              </li>
            ))}
          </ul>
        )}

        {adding ? (
          <form onSubmit={add} className="space-y-3 rounded-panel border border-line p-3">
            <Field label="Name"><Input value={name} onChange={e => setName(e.target.value)} placeholder="My Google, Work, iPhone…" maxLength={80} autoFocus /></Field>
            <Field label="Secret calendar link" hint="It works like a password: HomeHub keeps it encrypted and never shows it again.">
              <Input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://… or webcal://…" autoComplete="off" spellCheck={false} />
            </Field>
            <div>
              <span className="text-ui font-medium text-ink">Colour</span>
              <div className="mt-1.5 flex gap-2" role="radiogroup" aria-label="Colour">
                {COLORS.map(cl => (
                  <button key={cl} type="button" role="radio" aria-checked={color === cl} aria-label={cl} onClick={() => setColor(cl)}
                    className={cn('flex h-10 w-10 items-center justify-center rounded-full text-white', color === cl && 'ring-2 ring-ink ring-offset-2 ring-offset-surface')}
                    style={{ background: cl }}>{color === cl && <Check size={18} aria-hidden />}</button>
                ))}
              </div>
            </div>
            <label className="flex min-h-11 items-center gap-2 text-base text-ink">
              <input type="checkbox" checked={share} onChange={e => setShare(e.target.checked)} className="h-5 w-5 accent-[rgb(var(--action))]" />
              Also show it on the family calendar and kitchen display
            </label>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || !url.trim()}>Add calendar</Button>
              <Button type="button" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
            </div>
          </form>
        ) : (
          <Button icon={CalendarPlus} onClick={() => setAdding(true)}>Add a calendar</Button>
        )}

        <div className="space-y-1.5 pt-1">
          {HOW.map(h => (
            <details key={h.name} className="group rounded-control border border-line">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-3 text-base font-medium text-ink">
                Where's the link? {h.name}
                <ChevronDown size={18} aria-hidden className="text-muted transition-transform group-open:rotate-180" />
              </summary>
              <ol className="list-decimal space-y-1 px-8 pb-3 text-base text-muted">
                {h.steps.map(st => <li key={st}>{st}</li>)}
              </ol>
            </details>
          ))}
        </div>
      </div>
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} confirmLabel="Remove"
        title={`Remove ${removing?.name}?`} description="Its events leave HomeHub. Your calendar itself isn't touched."
        onConfirm={async () => { try { await removeMyCalendar(removing!.id); load() } catch (e) { toast.error(errorText(e)) } }} />
    </Panel>
  )
}
