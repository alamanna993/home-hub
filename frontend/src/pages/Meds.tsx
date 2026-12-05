import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { BellOff, BellRing, Pill, Plus, X } from 'lucide-react'
import {
  addMed, editMed, errorText, getMedHistory, getMeds, removeMed,
  type MedFields, type MedHistory, type MedKind, type Medicine, type MedsData,
} from '../lib/api'
import MedsToday from '../components/MedsToday'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Field, Input, Page, PageHeader, Panel, Skeleton } from '../components/ui'
import { formatTime, getUse24 } from '../lib/time'
import { cn } from '../lib/utils'

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']   // 0 = Monday, as the server counts
const PRESETS = [{ t: '08:00', label: 'Morning' }, { t: '12:00', label: 'Noon' }, { t: '18:00', label: 'Evening' }, { t: '21:00', label: 'Bedtime' }]

function when(m: Medicine) {
  if (m.as_needed) return 'When needed'
  const use24 = getUse24()
  const times = m.times.map(t => formatTime(t, use24)).join(', ')
  return m.days.length ? `${times} · ${m.days.map(d => DAYS[d]).join(', ')}` : `${times} · every day`
}

/** Each person's own vitamins and medicine: what and when, a count of what's left, and Telegram reminders. Private. */
export default function Meds() {
  const [data, setData] = useState<MedsData | null>(null)
  const [history, setHistory] = useState<MedHistory | null>(null)
  const [editing, setEditing] = useState<Medicine | 'new' | null>(null)
  const [error, setError] = useState('')

  const load = () => {
    getMeds().then(d => { setData(d); setError('') }).catch(e => setError(errorText(e, "Your list couldn't load")))
    getMedHistory().then(setHistory).catch(() => {})
  }
  useEffect(() => { load() }, [])

  if (error) return <Page><PageHeader title="Vitamins & medicine" /><p role="alert" className="text-danger">{error}</p></Page>
  if (!data) return <Page><PageHeader title="Vitamins & medicine" /><Skeleton className="h-64" /></Page>
  const anyRemind = data.medicines.some(m => m.remind && !m.paused && !m.as_needed)

  return (
    <Page>
      <PageHeader title="Vitamins & medicine" description="Only you can see this list."
        actions={<Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>Add</Button>} />

      {data.medicines.length === 0 ? (
        <Panel padded={false}>
          <EmptyState icon={Pill} title="Nothing on your list yet"
            description="Add a vitamin or medicine, the times you take it, and HomeHub keeps track and reminds you."
            action={<Button variant="primary" icon={Plus} onClick={() => setEditing('new')}>Add one</Button>} />
        </Panel>
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 grid-cols-1 gap-5">
            <MedsToday onPage data={data} onChanged={d => { setData(d); getMedHistory().then(setHistory).catch(() => {}) }} />
            {anyRemind && <Reminders data={data} />}
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-5">
            <Panel padded={false} title="My list">
              <ul className="divide-y divide-line">
                {data.medicines.map(m => (
                  <li key={m.id}>
                    <button type="button" onClick={() => setEditing(m)} className="flex min-h-16 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-ink/[0.04]">
                      <span className="w-8 text-center text-2xl" aria-hidden>{m.kind === 'medicine' ? '💊' : '🌿'}</span>
                      <span className={cn('min-w-0 flex-1', m.paused && 'opacity-60')}>
                        <span className="block truncate text-base font-medium text-ink">{m.name}{m.dose && <span className="font-normal text-muted"> · {m.dose}</span>}</span>
                        <span className="block truncate text-sm text-muted">{when(m)}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        {m.paused ? <Badge>Paused</Badge> : m.low ? <Badge tone="warn">{m.stock} left</Badge>
                          : m.stock != null ? <span className="text-sm text-muted tnum">{m.stock} left</span> : null}
                        {!m.paused && !m.as_needed && (m.remind
                          ? <BellRing size={16} aria-label="Reminders on" className="text-muted" />
                          : <BellOff size={16} aria-label="Reminders off" className="text-muted/60" />)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
            {history && history.medicines.length > 0 && <History h={history} />}
          </div>
        </div>
      )}

      <MedEditor open={editing !== null} med={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={load} />
    </Page>
  )
}

function Reminders({ data }: { data: MedsData }) {
  return (
    <section aria-label="Reminders" className={cn('rounded-panel border p-4 text-base',
      data.telegram_linked ? 'border-line bg-surface' : 'border-honey/40 bg-honey/10')}>
      <p className="flex items-center gap-2 font-semibold text-ink"><BellRing size={18} aria-hidden className="text-action" /> Reminders</p>
      {data.telegram_linked ? (
        <p className="mt-1 text-muted">Emerald messages your Telegram chat at each time, unless it's already marked. Reply “took them” and it's ticked off here.</p>
      ) : (
        <p className="mt-1 text-ink">
          Reminders come to your own Telegram chat with Emerald.{' '}
          {data.diary_set_up
            ? <>Link it in <Link to="/diary" className="font-semibold text-action underline">Food diary</Link>, Goals and settings, Telegram.</>
            : <>Set up your <Link to="/diary" className="font-semibold text-action underline">food diary</Link> first, then link Telegram in its settings.</>}
          {' '}Until then, what's due shows on your Me page.
        </p>
      )}
    </section>
  )
}

function History({ h }: { h: MedHistory }) {
  const dayLabel = (iso: string) => new Date(iso + 'T12:00').toLocaleDateString(undefined, { weekday: 'narrow' })
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { if (box.current) box.current.scrollLeft = box.current.scrollWidth }, [h])   // today in view on a phone
  return (
    <Panel title="Last two weeks">
      <div ref={box} className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-y-1.5 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-surface"><span className="sr-only">Medicine</span></th>
              {h.days.map(d => <th key={d} scope="col" className="px-px text-center font-medium text-muted" title={d}>{dayLabel(d)}</th>)}
            </tr>
          </thead>
          <tbody>
            {h.medicines.map(m => (
              <tr key={m.id}>
                <th scope="row" className="sticky left-0 z-10 max-w-[6rem] truncate bg-surface pr-1.5 text-left font-medium text-ink">{m.name}</th>
                {m.cells.map(c => {
                  const all = c.due > 0 && c.taken >= c.due
                  const some = c.taken > 0 && !all
                  const today = c.day === h.days[h.days.length - 1]   // today isn't over: not taken yet isn't missed
                  const label = m.as_needed ? (c.taken ? `${c.taken} taken` : 'none') : c.due ? `${c.taken} of ${c.due} taken` : 'nothing due'
                  return (
                    <td key={c.day} className="px-px text-center" title={`${c.day}: ${label}`}>
                      <span aria-label={`${c.day}: ${label}`} className={cn('mx-auto block h-3.5 w-3.5 rounded-full',
                        m.as_needed ? (c.taken ? 'bg-action/70' : 'bg-line/50')
                          : all ? 'bg-emerald' : some ? 'bg-honey' : c.due && !today ? 'border-2 border-danger/50' : 'bg-line/50')} />
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-emerald" aria-hidden /> All taken</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-honey" aria-hidden /> Some</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full border-2 border-danger/50" aria-hidden /> Missed</span>
      </p>
    </Panel>
  )
}

interface Form { name: string; kind: MedKind; dose: string; asNeeded: boolean; times: string[]; days: number[]; note: string
  stock: string; per_dose: string; refill_at: string; remind: boolean; paused: boolean }

const blank: Form = { name: '', kind: 'vitamin', dose: '', asNeeded: false, times: ['08:00'], days: [], note: '', stock: '', per_dose: '1', refill_at: '', remind: true, paused: false }

function MedEditor({ open, med, onClose, onSaved }: { open: boolean; med: Medicine | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Form>(blank)
  const [custom, setCustom] = useState('')
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    if (!open) return
    setCustom('')
    setF(med ? {
      name: med.name, kind: med.kind, dose: med.dose ?? '', asNeeded: med.as_needed, times: med.as_needed ? ['08:00'] : med.times,
      days: med.days, note: med.note ?? '', stock: med.stock?.toString() ?? '', per_dose: String(med.per_dose || 1),
      refill_at: med.refill_at?.toString() ?? '', remind: med.remind, paused: med.paused,
    } : blank)
  }, [open, med])

  const set = (patch: Partial<Form>) => setF(cur => ({ ...cur, ...patch }))
  const toggleTime = (t: string) => set({ times: f.times.includes(t) ? f.times.filter(x => x !== t) : [...f.times, t].sort() })
  const toggleDay = (d: number) => {   // the last day can't be turned off (no days would mean every day)
    const days = f.days.includes(d) ? f.days.filter(x => x !== d) : [...f.days, d].sort()
    if (days.length) set({ days: days.length === 7 ? [] : days })
  }
  const num = (s: string) => (s.trim() === '' ? null : Math.max(0, Math.round(Number(s)) || 0))
  const use24 = getUse24()
  const ok = !!f.name.trim() && (f.asNeeded || f.times.length > 0)

  async function save(e?: FormEvent) {
    e?.preventDefault()
    if (!ok) return
    const body: MedFields = {
      name: f.name.trim(), kind: f.kind, dose: f.dose.trim() || null, note: f.note.trim() || null,
      times: f.asNeeded ? [] : f.times, days: f.days.length === 7 ? [] : f.days, remind: f.remind, paused: f.paused,
      stock: num(f.stock), per_dose: Math.max(1, num(f.per_dose) ?? 1), refill_at: num(f.refill_at),
    }
    setSaving(true)
    try {
      if (med) await editMed(med.id, body); else await addMed(body)
      toast.success(med ? 'Saved' : `${body.name} added`)
      onClose(); onSaved()
    } catch (err) { toast.error(errorText(err)) } finally { setSaving(false) }
  }

  const chip = (on: boolean) => cn('min-h-11 rounded-full border px-3.5 text-base font-medium', on ? 'border-transparent bg-action text-action-on' : 'border-line bg-surface text-ink')
  return (
    <>
      <Dialog open={open} onClose={onClose} title={med ? `Edit ${med.name}` : 'Add a vitamin or medicine'}
        footer={<>
          {med && <Button variant="ghost" className="mr-auto text-danger" onClick={() => setRemoving(true)}>Remove</Button>}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ok || saving} onClick={() => save()}>{saving ? 'Saving…' : 'Save'}</Button>
        </>}>
        <form onSubmit={save} className="space-y-4">
          <Field label="Name"><Input autoFocus={!med} value={f.name} onChange={e => set({ name: e.target.value })} maxLength={80} placeholder="Vitamin D" /></Field>
          <div className="flex gap-2" role="group" aria-label="Kind">
            {(['vitamin', 'medicine'] as MedKind[]).map(k => (
              <button key={k} type="button" aria-pressed={f.kind === k} onClick={() => set({ kind: k })} className={chip(f.kind === k)}>
                {k === 'vitamin' ? '🌿 Vitamin' : '💊 Medicine'}
              </button>
            ))}
          </div>
          <Field label="How much" hint="Optional, e.g. 1 tablet, 500 mg, 2 gummies">
            <Input value={f.dose} onChange={e => set({ dose: e.target.value })} maxLength={60} />
          </Field>

          <div>
            <p className="mb-1.5 text-ui font-medium text-ink">When</p>
            <div className="flex gap-2" role="group" aria-label="When">
              <button type="button" aria-pressed={!f.asNeeded} onClick={() => set({ asNeeded: false })} className={chip(!f.asNeeded)}>At set times</button>
              <button type="button" aria-pressed={f.asNeeded} onClick={() => set({ asNeeded: true })} className={chip(f.asNeeded)}>Only when needed</button>
            </div>
          </div>

          {!f.asNeeded && <>
            <div>
              <p className="mb-1.5 text-ui font-medium text-ink">Times</p>
              <div className="flex flex-wrap gap-2">
                {PRESETS.map(p => (
                  <button key={p.t} type="button" aria-pressed={f.times.includes(p.t)} onClick={() => toggleTime(p.t)} className={chip(f.times.includes(p.t))}>
                    {p.label} <span className="opacity-75">{formatTime(p.t, use24)}</span>
                  </button>
                ))}
                {f.times.filter(t => !PRESETS.some(p => p.t === t)).map(t => (
                  <button key={t} type="button" onClick={() => toggleTime(t)} className={cn(chip(true), 'flex items-center gap-1')} aria-label={`Remove ${formatTime(t, use24)}`}>
                    {formatTime(t, use24)} <X size={16} aria-hidden />
                  </button>
                ))}
              </div>
              <div className="mt-2 flex items-center gap-2">
                <Input type="time" value={custom} onChange={e => setCustom(e.target.value)} className="w-36" aria-label="Another time" />
                <Button size="sm" disabled={!custom || f.times.includes(custom) || f.times.length >= 6}
                  onClick={() => { toggleTime(custom); setCustom('') }}>Add time</Button>
              </div>
              {f.times.length === 0 && <p className="mt-1 text-sm text-danger">Pick at least one time, or choose “Only when needed”.</p>}
            </div>
            <div>
              <p className="mb-1.5 text-ui font-medium text-ink">Days <span className="font-normal text-muted">{f.days.length === 0 || f.days.length === 7 ? '· every day' : ''}</span></p>
              <div className="flex flex-wrap gap-1.5">
                {DAYS.map((d, i) => {
                  const on = f.days.length === 0 || f.days.includes(i)
                  return (
                    <button key={d} type="button" aria-pressed={on}
                      onClick={() => (f.days.length === 0 ? set({ days: [0, 1, 2, 3, 4, 5, 6].filter(x => x !== i) }) : toggleDay(i))}
                      className={cn('h-11 w-12 rounded-full border text-base font-medium', on ? 'border-transparent bg-action/15 text-ink' : 'border-line bg-surface text-muted')}>
                      {d}
                    </button>
                  )
                })}
              </div>
            </div>
          </>}

          <Field label="Note" hint="Optional, e.g. with food">
            <Input value={f.note} onChange={e => set({ note: e.target.value })} maxLength={200} />
          </Field>

          <div className="grid grid-cols-3 gap-3">
            <Field label="Left"><Input inputMode="numeric" value={f.stock} onChange={e => set({ stock: e.target.value.replace(/\D/g, '') })} placeholder="—" /></Field>
            <Field label="Per dose"><Input inputMode="numeric" value={f.per_dose} onChange={e => set({ per_dose: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Refill at"><Input inputMode="numeric" value={f.refill_at} onChange={e => set({ refill_at: e.target.value.replace(/\D/g, '') })} placeholder="—" /></Field>
          </div>
          <p className="-mt-2 text-sm text-muted">Optional. Each dose taken comes off the count, and you're told when it's time to refill.</p>

          {!f.asNeeded && (
            <label className="flex items-start gap-2.5 text-base text-ink">
              <input type="checkbox" className="mt-1 h-5 w-5 accent-[rgb(var(--action))]" checked={f.remind} onChange={e => set({ remind: e.target.checked })} />
              <span>Remind me<span className="block text-sm text-muted">A Telegram message from Emerald at each time, unless it's already marked.</span></span>
            </label>
          )}
          {med && (
            <label className="flex items-start gap-2.5 text-base text-ink">
              <input type="checkbox" className="mt-1 h-5 w-5 accent-[rgb(var(--action))]" checked={f.paused} onChange={e => set({ paused: e.target.checked })} />
              <span>Paused<span className="block text-sm text-muted">Not taking it for now: no reminders, and it's off today's list.</span></span>
            </label>
          )}
          <button type="submit" hidden />
        </form>
      </Dialog>
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} confirmLabel="Remove"
        title={`Remove ${med?.name}?`} description="Its history goes too. To stop for a while, pause it instead."
        onConfirm={async () => { try { await removeMed(med!.id); setRemoving(false); onClose(); onSaved() } catch (e) { toast.error(errorText(e)) } }} />
    </>
  )
}
