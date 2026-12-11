import { useEffect, useState } from 'react'
import { CalendarPlus, ChevronDown, Clock, MoreHorizontal, Pencil, Plus, Refrigerator, RotateCcw, Snowflake, Trash2, UtensilsCrossed } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  deleteLeftover, errorText, getLeftovers, planLeftover, updateLeftover,
  type Leftover, type LeftoverList, type MealType,
} from '../lib/api'
import { Button, ConfirmDialog, Dialog, EmptyState, Field, IconButton, Input, Menu, Page, PageHeader, Panel, Select, Skeleton } from '../components/ui'
import { LeftoverRow, SaveLeftoversDialog, dayWord, localDay, ymd } from '../components/LeftoverSheet'
import { cn } from '../lib/utils'

type Editing =
  | { kind: 'edit'; l: Leftover }
  | { kind: 'plan'; l: Leftover }
  | null

/** Leftovers: what's in the fridge and freezer, the first to go at the top. */
export default function Leftovers() {
  const [data, setData] = useState<LeftoverList | null>(null)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<Editing>(null)
  const [removing, setRemoving] = useState<Leftover | null>(null)
  const [showFinished, setShowFinished] = useState(false)

  const load = () => getLeftovers(true).then(setData).catch(e => { toast.error(errorText(e)); setData({ leftovers: [], default_days: 4, finished: [] }) })
  useEffect(() => { load() }, [])

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); load() } catch (e) { toast.error(errorText(e)) }
  }

  const fridge = data?.leftovers.filter(l => !l.frozen) ?? []
  const freezer = data?.leftovers.filter(l => l.frozen) ?? []
  const finished = data?.finished ?? []

  const more = (l: Leftover) => (
    <Menu label={`More for ${l.title}`}
      trigger={<IconButton icon={MoreHorizontal} label={`More for ${l.title}`} size="sm" />}
      items={[
        ...(l.servings && l.servings > 1 ? [{ label: 'Ate some', icon: UtensilsCrossed, hint: `${l.servings - 1} left after`,
          onSelect: () => run(() => updateLeftover(l.id, { ate_some: true }), `One serving of the ${l.title.toLowerCase()} eaten`) }] : []),
        { label: 'Plan it for a meal', icon: CalendarPlus, onSelect: () => setEditing({ kind: 'plan', l }) },
        { label: 'Change name or date', icon: Pencil, onSelect: () => setEditing({ kind: 'edit', l }) },
        l.frozen
          ? { label: 'Thawed: back in the fridge', icon: Refrigerator,
              onSelect: () => run(() => updateLeftover(l.id, { frozen: false }), `${l.title} is back in the fridge`) }
          : { label: 'Put it in the freezer', icon: Snowflake,
              onSelect: () => run(() => updateLeftover(l.id, { frozen: true }), `${l.title} is in the freezer`) },
        { separator: true as const },
        { label: 'Remove (saved by mistake)', icon: Trash2, danger: true, onSelect: () => setRemoving(l) },
      ]} />
  )

  const list = (rows: Leftover[]) => (
    <ul className="-my-1 divide-y divide-line">
      {rows.map(l => <LeftoverRow key={l.id} l={l} onChanged={load} extra={more(l)} />)}
    </ul>
  )

  return (
    <Page className="max-w-3xl">
      <PageHeader title="Leftovers"
        description={`Cooked food kept from a meal. Each keeps ${data?.default_days ?? 4} days unless you change it, and the family gets a reminder every morning until it's eaten.`}
        actions={<Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add leftovers</Button>} />

      {!data ? (
        <Panel><div className="space-y-3"><Skeleton className="h-10" /><Skeleton className="h-10" /></div></Panel>
      ) : !data.leftovers.length ? (
        <EmptyState icon={Refrigerator} title="No leftovers in the fridge"
          description="Save some from a meal on the Meals page, or add them here."
          action={<Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add leftovers</Button>} />
      ) : (
        <div className="space-y-4">
          {fridge.length > 0 && <Panel title="In the fridge" description="The first to go is at the top.">{list(fridge)}</Panel>}
          {freezer.length > 0 && <Panel title="In the freezer" description="These join the morning reminder in their last week.">{list(freezer)}</Panel>}
        </div>
      )}

      {finished.length > 0 && (
        <section className="mt-6">
          <button type="button" onClick={() => setShowFinished(s => !s)} aria-expanded={showFinished}
            className="flex items-center gap-1.5 rounded-control text-ui font-medium text-muted hover:text-ink">
            <ChevronDown size={16} className={cn('transition-transform', showFinished && 'rotate-180')} aria-hidden />
            Recently finished ({finished.length})
          </button>
          {showFinished && (
            <ul className="mt-2 divide-y divide-line rounded-panel border border-line bg-surface px-4">
              {finished.map(l => (
                <li key={l.id} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-ink">{l.title}</p>
                    <p className="text-xs text-muted">
                      {l.status === 'eaten' ? 'Eaten' : 'Tossed'}{l.finished_by ? ` by ${l.finished_by}` : ''}
                      {l.finished_at ? `, ${new Date(l.finished_at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}` : ''}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" icon={RotateCcw}
                    onClick={() => run(() => updateLeftover(l.id, { status: 'in' }), `${l.title} is back on the list`)}>
                    Put back
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <SaveLeftoversDialog open={adding} meal={null} defaultDays={data?.default_days} onClose={() => setAdding(false)} onSaved={load} />
      {editing?.kind === 'edit' && <EditDialog l={editing.l} onClose={() => setEditing(null)} onSaved={load} />}
      {editing?.kind === 'plan' && <PlanDialog l={editing.l} onClose={() => setEditing(null)} onSaved={load} />}
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)}
        title={`Remove ${removing?.title ?? ''}?`}
        description="Only for leftovers saved by mistake. To say they're gone, use Ate it or Tossed instead."
        confirmLabel="Remove" tone="danger"
        onConfirm={async () => { try { await deleteLeftover(removing!.id); load() } catch (e) { toast.error(errorText(e)) } }} />
    </Page>
  )
}

function EditDialog({ l, onClose, onSaved }: { l: Leftover; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(l.title)
  const [until, setUntil] = useState(l.good_until)
  const [servings, setServings] = useState(l.servings ? String(l.servings) : '')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      await updateLeftover(l.id, { title: title.trim(), good_until: until, servings: servings ? Number(servings) : 0 })
      toast.success('Saved'); onSaved(); onClose()
    } catch (e) { toast.error(errorText(e)) } finally { setSaving(false) }
  }
  return (
    <Dialog open onClose={onClose} size="sm" title={`Change ${l.title}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={saving} disabled={!title.trim() || !until} onClick={save}>Save</Button></>}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); save() }}>
        <Field label="Name" required><Input value={title} onChange={e => setTitle(e.target.value)} /></Field>
        <Field label="Good until" hint={until ? `The last day to eat it: ${dayWord(localDay(until))}.` : undefined}>
          <Input type="date" value={until} min={l.made_on} onChange={e => setUntil(e.target.value)} />
        </Field>
        <Field label="About how many servings?">
          <Input type="number" inputMode="numeric" min={0} max={30} value={servings} className="w-24"
            onChange={e => setServings(e.target.value.replace(/\D/g, '').slice(0, 2))} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

function PlanDialog({ l, onClose, onSaved }: { l: Leftover; onClose: () => void; onSaved: () => void }) {
  const today = ymd(new Date())
  const [day, setDay] = useState(today)
  const [type, setType] = useState<MealType>(new Date().getHours() < 14 ? 'lunch' : 'dinner')
  const [saving, setSaving] = useState(false)
  const late = day > l.good_until
  async function save() {
    setSaving(true)
    try {
      const r = await planLeftover(l.id, day, type)
      toast.success(`${r.meal.title} is on the plan for ${dayWord(localDay(day))}`); onSaved(); onClose()
    } catch (e) { toast.error(errorText(e)) } finally { setSaving(false) }
  }
  return (
    <Dialog open onClose={onClose} size="sm" title={`Plan the ${l.title.toLowerCase()}`}
      description="It goes on the meal plan as leftovers, so the food diaries count it too."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={CalendarPlus} loading={saving} onClick={save}>Plan it</Button></>}>
      <div className="space-y-4">
        <Field label="Day" hint={late
          ? <span className="inline-flex items-center gap-1 text-warn"><Clock size={14} aria-hidden />That's after its last good day ({dayWord(localDay(l.good_until))}).</span>
          : `Good until ${dayWord(localDay(l.good_until))}.`}>
          <Input type="date" value={day} min={today} onChange={e => setDay(e.target.value || today)} />
        </Field>
        <Field label="Meal">
          <Select value={type} onChange={e => setType(e.target.value as MealType)}>
            <option value="breakfast">Breakfast</option>
            <option value="lunch">Lunch</option>
            <option value="dinner">Dinner</option>
          </Select>
        </Field>
      </div>
    </Dialog>
  )
}
