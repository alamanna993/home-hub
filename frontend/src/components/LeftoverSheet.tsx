import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Minus, Plus, Refrigerator, Snowflake, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  errorText, getLeftovers, saveLeftovers, updateLeftover,
  type Leftover, type LeftoverList, type Meal,
} from '../lib/api'
import { Badge, Button, Dialog, Field, IconButton, Input, Panel, type BadgeTone } from './ui'
import { cn } from '../lib/utils'

/** Leftovers: cooked food kept from a meal (see GLOSSARY.md). Shared pieces for Meals, Me, Family, Alerts and the page. */

/** Every leftovers card on the screen reloads when one of them changes something */
const EVENT = 'homehub:leftovers'
export const leftoversChanged = () => window.dispatchEvent(new Event(EVENT))
export function useLeftovers() {
  const [data, setData] = useState<LeftoverList | null>(null)
  useEffect(() => {
    const load = () => getLeftovers(true).then(setData).catch(() => setData(null))   // with the last month's finished ones
    load()
    window.addEventListener(EVENT, load)
    return () => window.removeEventListener(EVENT, load)
  }, [])
  return data
}

// Date-only strings must not go through new Date(iso): UTC parsing can shift them a day
export const localDay = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d)
}
export const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const addDays = (iso: string, n: number) => { const d = localDay(iso); d.setDate(d.getDate() + n); return d }

/** 'Friday' inside the coming week, else 'Mar 9' */
export function dayWord(d: Date) {
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const diff = Math.round((d.getTime() - today.getTime()) / 86400000)
  if (diff === 0) return 'today'
  if (diff === 1) return 'tomorrow'
  if (diff > 1 && diff < 7) return d.toLocaleDateString(undefined, { weekday: 'long' })
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function leftoverBadge(l: Leftover): { tone: BadgeTone; text: string; frozen?: boolean } {
  switch (l.state) {
    case 'past': return { tone: 'danger', text: 'Past its date' }
    case 'last_day': return { tone: 'warn', text: 'Last day' }
    case 'soon': return { tone: 'action', text: '1 day left' }
    case 'frozen': return { tone: 'neutral', text: `Frozen until ${dayWord(localDay(l.good_until))}`, frozen: true }
    default: return { tone: 'neutral', text: `${l.days_left} days left`, frozen: l.frozen }
  }
}

/** 'From Sunday's dinner' / 'Made Dec 9' */
export function leftoverFrom(l: Leftover) {
  const made = localDay(l.made_on)
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const ago = Math.round((today.getTime() - made.getTime()) / 86400000)
  const day = ago === 0 ? 'today' : ago === 1 ? 'yesterday' : ago < 7
    ? made.toLocaleDateString(undefined, { weekday: 'long' })
    : made.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  if (!l.meal_type) return `Made ${day}`
  return ago === 1 && l.meal_type === 'dinner' ? "From last night's dinner" : `From ${day}'s ${l.meal_type}`
}

export function LeftoverBadge({ l, className }: { l: Leftover; className?: string }) {
  const b = leftoverBadge(l)
  return <Badge tone={b.tone} icon={b.frozen ? Snowflake : undefined} className={className}>{b.text}</Badge>
}

/** Marking one eaten or tossed, with a toast that can undo it */
export async function finishLeftover(l: Leftover, status: 'eaten' | 'tossed', after: () => void) {
  try {
    await updateLeftover(l.id, { status })
    after(); leftoversChanged()
    toast.success(t => (
      <span className="flex items-center gap-3">
        {status === 'eaten' ? `Ate the ${l.title.toLowerCase()}` : `Tossed the ${l.title.toLowerCase()}`}
        <button type="button" className="font-medium text-action underline"
          onClick={async () => { toast.dismiss(t.id); await updateLeftover(l.id, { status: 'in' }).catch(() => {}); after(); leftoversChanged() }}>
          Undo
        </button>
      </span>
    ), { duration: 8000 })
  } catch (e) { toast.error(errorText(e)) }
}

function Stepper({ value, onChange, min = 0, max = 14, label }: {
  value: number; onChange: (n: number) => void; min?: number; max?: number; label: string
}) {
  return (
    <div className="flex items-center gap-2" role="group" aria-label={label}>
      <IconButton icon={Minus} label="One day less" variant="secondary" size="sm" disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))} />
      <span className="min-w-[4.5rem] text-center text-base font-semibold tnum text-ink" aria-live="polite">
        {value} {value === 1 ? 'day' : 'days'}
      </span>
      <IconButton icon={Plus} label="One day more" variant="secondary" size="sm" disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))} />
    </div>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-control py-1 text-left">
      <span className="flex items-center gap-2 text-sm text-ink"><Snowflake size={16} className="text-muted" aria-hidden />{label}</span>
      <span className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', checked ? 'bg-action' : 'bg-ink/20')}>
        <span className={cn('absolute top-1 h-5 w-5 rounded-full bg-surface shadow transition-all', checked ? 'left-6' : 'left-1')} />
      </span>
    </button>
  )
}

/** "Save the chili as leftovers": from a planned meal, or anything else (takeout) when `meal` is null */
export function SaveLeftoversDialog({ open, meal, defaultDays = 4, onClose, onSaved }: {
  open: boolean; meal: Meal | null; defaultDays?: number; onClose: () => void; onSaved?: (l: Leftover) => void
}) {
  const today = ymd(new Date())
  const [title, setTitle] = useState('')
  const [madeOn, setMadeOn] = useState(today)
  const [days, setDays] = useState(defaultDays)
  const [servings, setServings] = useState('')
  const [frozen, setFrozen] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setTitle(meal?.title ?? ''); setMadeOn(meal && meal.date < today ? meal.date : today)
    setDays(defaultDays); setServings(''); setFrozen(false)
  }, [open, meal?.id])

  const until = addDays(madeOn, days)
  const pastAlready = ymd(until) < today

  async function save() {
    if (!title.trim()) return
    setSaving(true)
    try {
      const l = await saveLeftovers({
        meal_plan_id: meal?.id, title: title.trim(), made_on: madeOn, days, frozen,
        servings: servings ? Number(servings) : null,
      })
      toast.success(l.frozen
        ? `${l.title} is in the freezer, good until ${dayWord(localDay(l.good_until))}`
        : `Leftovers saved, good until ${dayWord(localDay(l.good_until))}`)
      onSaved?.(l); leftoversChanged(); onClose()
    } catch (e) { toast.error(errorText(e, "Couldn't save the leftovers")) } finally { setSaving(false) }
  }

  return (
    <Dialog open={open} onClose={onClose} size="sm"
      title={meal ? `Save the ${meal.title.toLowerCase()} as leftovers` : 'Add leftovers'}
      description="We'll remind the family each morning until they're eaten."
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={saving} disabled={!title.trim()} onClick={save}>Save leftovers</Button>
      </>}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); save() }}>
        {!meal && (
          <>
            <Field label="What is it?" required>
              <Input autoFocus value={title} onChange={e => setTitle(e.target.value)} placeholder="Pizza from Friday" />
            </Field>
            <Field label="Made on">
              <Input type="date" value={madeOn} max={today} onChange={e => setMadeOn(e.target.value || today)} />
            </Field>
          </>
        )}
        {!frozen && (
          <Field label="Good for"
            hint={pastAlready ? 'That day has already passed.' : `Eat by the end of ${dayWord(until)}.`}>
            <Stepper value={days} onChange={setDays} max={14} label="How many days the leftovers keep" />
          </Field>
        )}
        <Field label="About how many servings?" hint="Optional. 'Ate some' counts them down.">
          <Input type="number" inputMode="numeric" min={1} max={30} value={servings}
            onChange={e => setServings(e.target.value.replace(/\D/g, '').slice(0, 2))} placeholder="3" className="w-24" />
        </Field>
        <Toggle checked={frozen} onChange={setFrozen} label="In the freezer (keeps about 3 months)" />
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

/** One leftover with its quick actions: the Leftovers page, and the Me / Family / Alerts cards */
export function LeftoverRow({ l, onChanged, compact, extra }: {
  l: Leftover; onChanged: () => void; compact?: boolean; extra?: React.ReactNode
}) {
  return (
    <li className={cn('flex flex-wrap items-center gap-x-3 gap-y-2', compact ? 'py-2.5' : 'py-3')}>
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{l.title}</span>
          <LeftoverBadge l={l} />
        </div>
        <p className="mt-0.5 text-xs text-muted">
          {leftoverFrom(l)}{l.servings ? `, about ${l.servings} serving${l.servings === 1 ? '' : 's'}` : ''}
          {l.note ? `. ${l.note}` : ''}
        </p>
      </div>
      <div className="flex items-center gap-1.5">
        <Button size="sm" icon={Check} onClick={() => finishLeftover(l, 'eaten', onChanged)}>Ate it</Button>
        <Button size="sm" variant="ghost" icon={Trash2} onClick={() => finishLeftover(l, 'tossed', onChanged)}
          className={l.state === 'past' ? 'text-danger' : undefined}>Tossed</Button>
        {extra}
      </div>
    </li>
  )
}

/** "Leftovers to eat" on Me and the Family page: the first three, hidden when the fridge has none */
export function LeftoversCard({ className }: { className?: string }) {
  const data = useLeftovers()
  const rows = (data?.leftovers ?? []).filter(l => l.state !== 'frozen')
  if (!rows.length) return null
  return (
    <Panel className={className} title="Leftovers to eat"
      actions={<Link to="/leftovers" className="text-ui text-action hover:underline">See all{rows.length > 3 ? ` ${rows.length}` : ''}</Link>}>
      <ul className="-my-2 divide-y divide-line">
        {rows.slice(0, 3).map(l => <LeftoverRow key={l.id} l={l} onChanged={() => {}} compact />)}
      </ul>
    </Panel>
  )
}

/** Under tonight's dinner on Me and the Family page: "Save leftovers", or when they keep till once saved */
export function DinnerLeftovers({ dinner, className }: { dinner: Meal | null; className?: string }) {
  const data = useLeftovers()
  const [open, setOpen] = useState(false)
  if (!dinner || !data) return null
  const saved = data.leftovers.find(l => l.meal_plan_id === dinner.id)
  if (!saved && data.finished?.some(l => l.meal_plan_id === dinner.id)) return null   // saved, and already eaten
  if (/^leftover/i.test(dinner.title)) return null   // dinner is leftovers: nothing new to save
  return (
    <div className={cn('flex min-h-12 items-center gap-3 px-4', className)}>
      <Refrigerator size={20} aria-hidden className="shrink-0 text-muted" />
      {saved ? (
        <span className="flex-1 text-sm text-muted">
          Leftovers saved, good until {dayWord(localDay(saved.good_until))}
        </span>
      ) : (
        <>
          <span className="flex-1 text-sm text-muted">Any of the {dinner.title.toLowerCase()} left over?</span>
          <Button size="sm" onClick={() => setOpen(true)}>Save leftovers</Button>
        </>
      )}
      <SaveLeftoversDialog open={open} meal={dinner} defaultDays={data.default_days} onClose={() => setOpen(false)} />
    </div>
  )
}
