import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { ArrowLeft, Star, Trash2 } from 'lucide-react'
import { Badge, Button, Field, IconButton, Input, Select, SlideOver, Tabs } from '../ui'
import { errorText, mediaUrl } from '../../lib/api'
import { addEntries, MEALS, round, saveFood, updateEntry, type FoodBits, type FoodEntry, type Meal } from '../../lib/diary'
import { AskTab, SavedTab, SearchTab, type Found, type Source } from './FoodSources'
import ServingsStepper from './ServingsStepper'
import { cn } from '../../lib/utils'

const num = (s: string) => (s.trim() === '' ? null : Number(s))
const str = (n: number | null | undefined) => (n == null ? '' : String(Math.round(n * 10) / 10))

/** A food being checked before it is saved: numbers are text while they are being typed */
interface Draft {
  name: string; amount: string; kcal: string; protein: string; carbs: string; fat: string; fiber: string; sugar: string
  rough: boolean; star: boolean
  /** how many of `amount`; the numbers above are the totals */
  servings: number
}
const toDraft = (f: FoodBits, rough = false): Draft => ({
  name: f.name, amount: f.amount ?? '', kcal: str(f.kcal), protein: str(f.protein), carbs: str(f.carbs), fat: str(f.fat),
  fiber: str(f.fiber), sugar: str(f.sugar), rough, star: false,
  servings: (f as { servings?: number }).servings || 1,
})
/** The same food, n servings: every number is scaled by the same ratio */
function scaled(d: Draft, n: number): Draft {
  const k = n / (d.servings || 1)
  const sc = (v: string) => { const x = num(v); return x == null || !Number.isFinite(x) ? v : str(x * k) }
  return { ...d, servings: n, kcal: sc(d.kcal), protein: sc(d.protein), carbs: sc(d.carbs), fat: sc(d.fat), fiber: sc(d.fiber), sugar: sc(d.sugar) }
}
const kcalOf = (d: Draft) => num(d.kcal) ?? Math.round((num(d.protein) ?? 0) * 4 + (num(d.carbs) ?? 0) * 4 + (num(d.fat) ?? 0) * 9)

type Tab = 'ask' | 'search' | 'saved' | 'manual'
const TABS: { id: Tab; label: string }[] = [
  { id: 'ask', label: 'Photo or words' }, { id: 'search', label: 'Search' }, { id: 'saved', label: 'My foods' }, { id: 'manual', label: 'Type it in' },
]

/** Add food to a meal: ask Emerald, search the food database, pick something saved, or type it. Changing a logged food opens the typed form. */
export default function FoodSheet({ open, onClose, day, meal, editing, onSaved }: {
  open: boolean
  onClose: () => void
  day: string
  meal: Meal
  editing: FoodEntry | null
  onSaved: () => void
}) {
  const [tab, setTab] = useState<Tab>('ask')
  const [which, setWhich] = useState<Meal>(meal)
  const [found, setFound] = useState<Found | null>(null)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setWhich(editing?.meal ?? meal); setFound(null); setDrafts([])
    setTab(editing ? 'manual' : 'ask')
  }, [open, editing, meal])

  function onFound(f: Found) { setFound(f); setDrafts(f.foods.map((x, i) => toDraft(x, !!f.rough?.[i]))) }
  const reviewing = !!found && !editing

  async function saveAll() {
    if (drafts.some(d => !d.name.trim())) { toast.error('Every food needs a name'); return }
    if (drafts.some(d => [d.kcal, d.protein, d.carbs, d.fat, d.fiber, d.sugar].some(v => { const n = num(v); return n != null && (!Number.isFinite(n) || n < 0) }))) {
      toast.error('Numbers only, and not below zero'); return
    }
    setBusy(true)
    try {
      await addEntries(drafts.map(d => ({
        day, meal: which, name: d.name.trim(), amount: d.amount.trim(), servings: d.servings, kcal: kcalOf(d), protein: num(d.protein) ?? 0,
        carbs: num(d.carbs) ?? 0, fat: num(d.fat) ?? 0, fiber: num(d.fiber) ?? undefined, sugar: num(d.sugar) ?? undefined,
        source: (found?.source ?? 'manual') as Source | 'manual', photo_url: found?.photo_url ?? undefined,
      })))
      for (const d of drafts.filter(x => x.star)) {
        await saveFood({ name: d.name.trim(), amount: d.amount.trim(), kcal: kcalOf(d), protein: num(d.protein) ?? 0,
          carbs: num(d.carbs) ?? 0, fat: num(d.fat) ?? 0, fiber: num(d.fiber), sugar: num(d.sugar) }).catch(() => {})
      }
      toast.success(drafts.length === 1 ? 'Added' : `Added ${drafts.length} foods`)
      onSaved(); onClose()
    } catch (e) { toast.error(errorText(e, "Couldn't save that")) }
    finally { setBusy(false) }
  }

  const total = drafts.reduce((s, d) => s + kcalOf(d), 0)
  const patch = (i: number, p: Partial<Draft>) => setDrafts(ds => ds.map((d, j) => (j === i ? { ...d, ...p } : d)))

  return (
    <SlideOver open={open} onClose={onClose} width={460}
      title={editing ? 'Change food' : reviewing ? 'Check and add' : 'Add food'}
      description={reviewing ? 'Fix anything that looks off. Nothing is saved until you add it.' : undefined}
      footer={reviewing ? (
        <div className="flex items-center justify-between gap-2 p-3">
          <Button icon={ArrowLeft} variant="ghost" onClick={() => setFound(null)}>Back</Button>
          <Button variant="primary" loading={busy} disabled={!drafts.length} onClick={saveAll}>
            Add {drafts.length} {drafts.length === 1 ? 'food' : 'foods'} · {round(total)} kcal
          </Button>
        </div>
      ) : undefined}>
      {reviewing ? (
        <div className="space-y-4 p-4">
          {found.photo_url && <img src={mediaUrl(found.photo_url)} alt="Your meal" className="max-h-44 w-full rounded-panel object-cover" />}
          {found.note && <p className="text-ui text-muted">{found.note}</p>}
          <Field label="Meal">
            <Select value={which} onChange={e => setWhich(e.target.value as Meal)}>{MEALS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</Select>
          </Field>
          <ul className="space-y-3">
            {drafts.map((d, i) => (
              <li key={i} className="rounded-panel border border-line bg-surface p-3">
                <div className="flex items-start gap-2">
                  <Input value={d.name} onChange={e => patch(i, { name: e.target.value })} aria-label="Food name" maxLength={200} className="font-medium" />
                  <IconButton icon={Star} label={d.star ? 'Will be kept in My foods' : 'Keep in My foods'} size="sm" aria-pressed={d.star}
                    className={cn('mt-1', d.star && 'text-honey')} onClick={() => patch(i, { star: !d.star })} />
                  <IconButton icon={Trash2} label={`Remove ${d.name}`} size="sm" className="mt-1" onClick={() => setDrafts(ds => ds.filter((_, j) => j !== i))} />
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <Input value={d.amount} onChange={e => patch(i, { amount: e.target.value })} aria-label="Amount (one serving)" placeholder="Amount" maxLength={100} />
                  {d.rough && <Badge tone="warn">Rough guess</Badge>}
                </div>
                <ServingsStepper className="mt-2" value={d.servings} onChange={n => setDrafts(ds => ds.map((x, j) => (j === i ? scaled(x, n) : x)))} />
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {([['kcal', 'Calories'], ['carbs', 'Carbs g'], ['protein', 'Protein g'], ['fat', 'Fat g']] as const).map(([k, label]) => (
                    <label key={k} className="min-w-0">
                      <span className="text-xs text-muted">{label}</span>
                      <Input inputMode="decimal" value={d[k]} onChange={e => patch(i, { [k]: e.target.value })} className="px-2" />
                    </label>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          {!drafts.length && <p className="text-ui text-muted">Nothing left to add. Go back to start again.</p>}
        </div>
      ) : (
        <div className="p-4">
          {!editing && <Tabs className="mb-4" label="How to add food" tabs={TABS} value={tab} onChange={setTab} />}
          {tab === 'ask' && !editing && <AskTab onFound={onFound} />}
          {tab === 'search' && !editing && <SearchTab onFound={onFound} />}
          {tab === 'saved' && !editing && <SavedTab onFound={onFound} />}
          {(tab === 'manual' || editing) && <ManualForm day={day} meal={which} setMeal={setWhich} editing={editing} onSaved={() => { onSaved(); onClose() }} />}
        </div>
      )}
    </SlideOver>
  )
}

/** Type a food in, or change one that is already logged. */
function ManualForm({ day, meal, setMeal, editing, onSaved }: {
  day: string; meal: Meal; setMeal: (m: Meal) => void; editing: FoodEntry | null; onSaved: () => void
}) {
  const [f, setF] = useState<Draft>(() => (editing ? toDraft(editing) : toDraft({ name: '', amount: '', kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: null, sugar: null })))
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (editing) setF(toDraft(editing)) }, [editing])
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: e.target.value }))
  const fromMacros = Math.round((num(f.protein) ?? 0) * 4 + (num(f.carbs) ?? 0) * 4 + (num(f.fat) ?? 0) * 9)
  const zeroEmpty = (s: string) => (s === '0' ? '' : s)

  async function save() {
    if (!f.name.trim()) { toast.error('Give the food a name'); return }
    const values = [f.kcal, f.protein, f.carbs, f.fat, f.fiber, f.sugar].map(num)
    if (values.some(v => v != null && (!Number.isFinite(v) || v < 0))) { toast.error('Numbers only, and not below zero'); return }
    const body = {
      name: f.name.trim(), amount: f.amount.trim(), servings: f.servings, meal, kcal: kcalOf(f),
      protein: num(f.protein) ?? 0, carbs: num(f.carbs) ?? 0, fat: num(f.fat) ?? 0,
      fiber: num(f.fiber) ?? undefined, sugar: num(f.sugar) ?? undefined,
    }
    setBusy(true)
    try {
      if (editing) await updateEntry(editing.id, body)
      else await addEntries([{ day, source: 'manual', ...body }])
      toast.success(editing ? 'Saved' : 'Added')
      onSaved()
    } catch (e) { toast.error(errorText(e, "Couldn't save that")) }
    finally { setBusy(false) }
  }

  return (
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); save() }}>
      {!editing && <p className="text-ui text-muted">Leave calories blank to work them out from carbs, protein and fat.</p>}
      <Field label="Food" required><Input data-autofocus value={f.name} onChange={set('name')} placeholder="Greek yogurt" maxLength={200} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Meal">
          <Select value={meal} onChange={e => setMeal(e.target.value as Meal)}>{MEALS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</Select>
        </Field>
        <Field label="Amount (one serving)"><Input value={f.amount} onChange={set('amount')} placeholder="1 cup" maxLength={100} /></Field>
      </div>
      <ServingsStepper value={f.servings} onChange={n => setF(p => scaled(p, n))} />
      <Field label={f.servings === 1 ? 'Calories' : 'Calories (all servings)'} hint={!f.kcal && fromMacros ? `${fromMacros} kcal from the numbers below` : undefined}>
        <Input inputMode="decimal" value={zeroEmpty(f.kcal)} onChange={set('kcal')} placeholder={fromMacros ? String(fromMacros) : '0'} />
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Carbs (g)"><Input inputMode="decimal" value={zeroEmpty(f.carbs)} onChange={set('carbs')} /></Field>
        <Field label="Protein (g)"><Input inputMode="decimal" value={zeroEmpty(f.protein)} onChange={set('protein')} /></Field>
        <Field label="Fat (g)"><Input inputMode="decimal" value={zeroEmpty(f.fat)} onChange={set('fat')} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Fiber (g)" hint="Optional"><Input inputMode="decimal" value={f.fiber} onChange={set('fiber')} /></Field>
        <Field label="Sugar (g)" hint="Optional"><Input inputMode="decimal" value={f.sugar} onChange={set('sugar')} /></Field>
      </div>
      <Button type="submit" variant="primary" className="w-full" loading={busy}>{editing ? 'Save' : 'Add'}</Button>
    </form>
  )
}
