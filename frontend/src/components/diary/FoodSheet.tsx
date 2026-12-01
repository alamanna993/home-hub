import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Button, Field, Input, Select, SlideOver } from '../ui'
import { errorText } from '../../lib/api'
import { addEntries, MEALS, updateEntry, type FoodEntry, type Meal } from '../../lib/diary'

const blank = { name: '', amount: '', kcal: '', protein: '', carbs: '', fat: '', fiber: '', sugar: '' }
type Form = typeof blank

const num = (s: string) => (s.trim() === '' ? null : Number(s))

/** Add a food by typing it in, or change one that is already logged. */
export default function FoodSheet({ open, onClose, day, meal, editing, onSaved }: {
  open: boolean
  onClose: () => void
  day: string
  meal: Meal
  editing: FoodEntry | null
  onSaved: () => void
}) {
  const [f, setF] = useState<Form>(blank)
  const [which, setWhich] = useState<Meal>(meal)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    if (editing) {
      setWhich(editing.meal)
      setF({
        name: editing.name, amount: editing.amount ?? '', kcal: String(editing.kcal), protein: String(editing.protein),
        carbs: String(editing.carbs), fat: String(editing.fat),
        fiber: editing.fiber == null ? '' : String(editing.fiber), sugar: editing.sugar == null ? '' : String(editing.sugar),
      })
    } else { setWhich(meal); setF(blank) }
  }, [open, editing, meal])

  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: e.target.value }))
  const fromMacros = Math.round((num(f.protein) ?? 0) * 4 + (num(f.carbs) ?? 0) * 4 + (num(f.fat) ?? 0) * 9)

  async function save() {
    if (!f.name.trim()) { toast.error('Give the food a name'); return }
    const values = [f.kcal, f.protein, f.carbs, f.fat, f.fiber, f.sugar].map(num)
    if (values.some(v => v != null && (!Number.isFinite(v) || v < 0))) { toast.error('Numbers only, and not below zero'); return }
    const kcal = num(f.kcal) ?? (fromMacros || 0)
    const body = {
      name: f.name.trim(), amount: f.amount.trim(), meal: which, kcal,
      protein: num(f.protein) ?? 0, carbs: num(f.carbs) ?? 0, fat: num(f.fat) ?? 0,
      fiber: num(f.fiber) ?? undefined, sugar: num(f.sugar) ?? undefined,
    }
    setBusy(true)
    try {
      if (editing) await updateEntry(editing.id, body)
      else await addEntries([{ day, source: 'manual', ...body }])
      toast.success(editing ? 'Saved' : 'Added')
      onSaved(); onClose()
    } catch (e) { toast.error(errorText(e, "Couldn't save that")) }
    finally { setBusy(false) }
  }

  return (
    <SlideOver open={open} onClose={onClose} title={editing ? 'Change food' : 'Add food'}
      description={editing ? undefined : 'Type in what you ate. Leave calories blank to work them out from carbs, protein and fat.'}
      footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>{editing ? 'Save' : 'Add'}</Button></div>}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); save() }}>
        <Field label="Food" required><Input data-autofocus value={f.name} onChange={set('name')} placeholder="Greek yogurt" maxLength={200} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Meal">
            <Select value={which} onChange={e => setWhich(e.target.value as Meal)}>
              {MEALS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Amount"><Input value={f.amount} onChange={set('amount')} placeholder="1 cup" maxLength={100} /></Field>
        </div>
        <Field label="Calories" hint={!f.kcal && fromMacros ? `${fromMacros} kcal from the numbers below` : undefined}>
          <Input inputMode="decimal" value={f.kcal} onChange={set('kcal')} placeholder={fromMacros ? String(fromMacros) : '0'} />
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Carbs (g)"><Input inputMode="decimal" value={f.carbs} onChange={set('carbs')} /></Field>
          <Field label="Protein (g)"><Input inputMode="decimal" value={f.protein} onChange={set('protein')} /></Field>
          <Field label="Fat (g)"><Input inputMode="decimal" value={f.fat} onChange={set('fat')} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Fiber (g)" hint="Optional"><Input inputMode="decimal" value={f.fiber} onChange={set('fiber')} /></Field>
          <Field label="Sugar (g)" hint="Optional"><Input inputMode="decimal" value={f.sugar} onChange={set('sugar')} /></Field>
        </div>
        <button type="submit" className="sr-only">Save</button>
      </form>
    </SlideOver>
  )
}
