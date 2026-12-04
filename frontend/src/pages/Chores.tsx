import { useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, Check, ClipboardList, History, MoreHorizontal, Pencil, Plus, RotateCcw, Trash2, UserPlus, X } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  getChores, createChore, completeChore, uncompleteChore, deleteChore, updateChore, deleteChoreCompletion, reassignChore, Chore,
  getFamily, createFamilyMember, updateFamilyMember, deleteFamilyMember, FamilyMember, getPastChores, clearPastChores, PastChore,
  errorText,
} from '../lib/api'
import EmojiPicker from '../components/EmojiPicker'
import PhotoPicker from '../components/PhotoPicker'
import PersonAvatar from '../components/PersonAvatar'
import {
  Badge, Button, ConfirmDialog, Dialog, EmptyState, Field, IconButton, Input, Menu, Page, PageHeader, Panel, Select, Tabs, Textarea,
} from '../components/ui'
import RewardsPanel from '../components/RewardsPanel'
import { cn } from '../lib/utils'
import { PARTS, PART_LABEL, coinWord } from '../lib/chores'
import type { ChorePart } from '../lib/api'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const FREQ_LABEL: Record<string, string> = { once: 'One-time', daily: 'Daily', weekly: 'Weekly', biweekly: 'Every 2 weeks', monthly: 'Monthly' }

type WhoMode = 'one' | 'turns' | 'each'
type ChoreForm = {
  title: string; icon: string; assigned_to: string; frequency: string; day_of_week: string
  part: ChorePart; steps: string; who: WhoMode; picked: string[]; coins: string; habit: boolean
}
const EMPTY_FORM: ChoreForm = {
  title: '', icon: '🧹', assigned_to: '', frequency: 'weekly', day_of_week: '',
  part: 'anytime', steps: '', who: 'one', picked: [], coins: '0', habit: false,
}

export default function Chores() {
  const [chores, setChores] = useState<Chore[]>([])
  const [members, setMembers] = useState<FamilyMember[]>([])
  const [past, setPast] = useState<PastChore[]>([])
  const [showAllPast, setShowAllPast] = useState(false)

  // Chore dialog: null = closed, 'new' = adding, a Chore = editing it
  const [choreDialog, setChoreDialog] = useState<Chore | 'new' | null>(null)
  const [form, setForm] = useState<ChoreForm>(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [reassign, setReassign] = useState<Chore | null>(null)
  const [reassignScope, setReassignScope] = useState<'period' | 'permanent'>('period')
  const [removing, setRemoving] = useState<Chore | null>(null)
  const [renaming, setRenaming] = useState<{ id: number; title: string } | null>(null)
  const [clearing, setClearing] = useState(false)

  // Family member dialog: null = closed, 'new' = adding
  const [memberDialog, setMemberDialog] = useState<FamilyMember | 'new' | null>(null)
  const [memberForm, setMemberForm] = useState<{ name: string; icon: string; photo_url: string | null; birthday: string; earns_coins: boolean }>({ name: '', icon: '🙂', photo_url: null, birthday: '', earns_coins: false })
  const [rewardsKey, setRewardsKey] = useState(0)
  const [removingMember, setRemovingMember] = useState<FamilyMember | null>(null)

  const load = () => {
    getChores().then(setChores).catch(() => {})
    getFamily().then(setMembers).catch(() => {})
    getPastChores().then(setPast).catch(() => {})
    setRewardsKey(k => k + 1)
  }
  useEffect(() => { load() }, [])

  function openNew(person = '') {
    setForm({ ...EMPTY_FORM, assigned_to: person }); setChoreDialog('new')
  }
  function openEdit(chore: Chore) {
    setForm({
      title: chore.title, icon: chore.icon || '🧹',
      // edit the real owner, not a temporary stand-in
      assigned_to: (chore.override_active ? chore.original_assigned_to : chore.assigned_to) || '',
      frequency: chore.frequency,
      day_of_week: chore.day_of_week != null ? String(chore.day_of_week) : '',
      part: chore.part || 'anytime', steps: (chore.steps || []).join('\n'),
      who: chore.rotation?.length ? 'turns' : 'one', picked: chore.rotation || [],
      coins: String(chore.coins || 0), habit: !!chore.habit,
    })
    setChoreDialog(chore)
  }

  async function saveChore() {
    if (!form.title.trim()) { toast.error('Give the chore a name'); return }
    const weekly = form.frequency === 'weekly' || form.frequency === 'biweekly'
    const day = weekly && form.day_of_week !== '' ? Number(form.day_of_week) : undefined
    const coins = Math.max(0, Math.min(100, Math.round(Number(form.coins) || 0)))
    if ((form.who === 'turns' || form.who === 'each') && form.picked.length < 2) { toast.error('Pick at least two people'); return }
    const extra = {
      part: form.part, steps: form.steps.split('\n').map(x => x.trim()).filter(Boolean), coins, habit: form.habit,
    }
    const base = { title: form.title.trim(), icon: form.icon, frequency: form.frequency, day_of_week: day, ...extra }
    setSaving(true)
    try {
      if (choreDialog === 'new') {
        if (form.who === 'each') {
          for (const name of form.picked) await createChore({ ...base, assigned_to: name })
          toast.success(`Added for ${form.picked.length} people`)
        } else if (form.who === 'turns') {
          await createChore({ ...base, rotation: form.picked })
          toast.success('Chore added')
        } else {
          await createChore({ ...base, assigned_to: form.assigned_to || undefined })
          toast.success('Chore added')
        }
      } else if (choreDialog) {
        await updateChore(choreDialog.id, form.who === 'turns'
          ? { ...base, rotation: form.picked, assigned_to: '' }
          : { ...base, rotation: [], assigned_to: form.assigned_to })
        toast.success('Chore updated')
      }
      setChoreDialog(null); load()
    } catch (e) { toast.error(errorText(e, "Couldn't save the chore")) } finally { setSaving(false) }
  }

  async function doReassign(person: string) {
    if (!reassign) return
    try {
      const updated = await reassignChore(reassign.id, person || null, reassignScope === 'permanent')
      toast.success(updated.override_active
        ? `${updated.title} is ${person}'s for now, then goes back to ${updated.original_assigned_to || 'anyone'}`
        : `${updated.title} is now ${person || 'anyone'}'s`)
      setReassign(null); load()
    } catch (e) { toast.error(errorText(e)) }
  }

  async function toggle(chore: Chore) {
    try {
      const updated = chore.done_this_period ? await uncompleteChore(chore.id) : await completeChore(chore.id)
      if (!chore.done_this_period) toast.success(`Checked off ${chore.title}`)
      // A checked-off one-time chore leaves the chart for the history section
      if (updated.frequency === 'once' && updated.done_this_period) setChores(cs => cs.filter(c => c.id !== updated.id))
      else setChores(cs => cs.map(c => c.id === updated.id ? updated : c))
      getPastChores().then(setPast).catch(() => {})
    } catch (e) { toast.error(errorText(e)) }
  }

  async function restore(p: PastChore) {
    try {
      await deleteChoreCompletion(p.id)
      toast.success(p.frequency === 'once' ? `${p.title} is back on the chart` : 'Check-off undone')
      load()
    } catch (e) { toast.error(errorText(e)) }
  }

  async function saveMember() {
    if (!memberForm.name.trim()) { toast.error('Enter a name'); return }
    try {
      const body = { name: memberForm.name.trim(), icon: memberForm.icon, photo_url: memberForm.photo_url ?? '', birthday: memberForm.birthday || null, earns_coins: memberForm.earns_coins }
      if (memberDialog === 'new') await createFamilyMember(body)
      else if (memberDialog) await updateFamilyMember(memberDialog.id, body)
      toast.success(memberDialog === 'new' ? `Added ${memberForm.name.trim()}` : 'Saved')
      setMemberDialog(null); load()
    } catch (e) { toast.error(errorText(e, "Couldn't save that person")) }
  }

  const byPerson = useMemo(() => {
    const map: Record<string, Chore[]> = {}
    for (const m of members) map[m.name] = []   // every family member gets their own section
    for (const c of chores) (map[c.assigned_to || 'Anyone'] ||= []).push(c)
    return Object.entries(map).sort(([a], [b]) => a === 'Anyone' ? 1 : b === 'Anyone' ? -1 : a.localeCompare(b))
  }, [chores, members])

  const memberOf = (name: string) => members.find(m => m.name === name)
  const doneCount = chores.filter(c => c.done_this_period).length
  const weekly = form.frequency === 'weekly' || form.frequency === 'biweekly'

  return (
    <Page>
      <PageHeader title="Chores" description={chores.length ? `${doneCount} of ${chores.length} done this period` : 'Who does what, checked off as it gets done.'}
        actions={<>
          <Button icon={UserPlus} onClick={() => { setMemberForm({ name: '', icon: '🙂', photo_url: null, birthday: '', earns_coins: false }); setMemberDialog('new') }}>Add person</Button>
          <Button variant="primary" icon={Plus} onClick={() => openNew()}>Add chore</Button>
        </>} />

      {members.length > 0 && (
        <div className="mb-5 flex flex-wrap items-center gap-1.5" aria-label="Family">
          {members.map(m => (
            <Menu key={m.id} label={`${m.name} options`}
              trigger={
                <button type="button" className="flex h-11 items-center gap-2 rounded-full border border-line bg-surface pl-1.5 pr-4 text-sm text-ink hover:border-muted/50">
                  <PersonAvatar name={m.name} icon={m.icon} photo={m.photo_url} size={32} />{m.name}
                </button>
              }
              items={[
                { label: 'Edit', icon: Pencil, onSelect: () => { setMemberForm({ name: m.name, icon: m.icon || '🙂', photo_url: m.photo_url ?? null, birthday: m.birthday || '', earns_coins: !!m.earns_coins }); setMemberDialog(m) } },
                { label: `Add a chore for ${m.name}`, icon: Plus, onSelect: () => openNew(m.name) },
                { separator: true },
                { label: 'Remove from family', icon: X, danger: true, onSelect: () => setRemovingMember(m) },
              ]} />
          ))}
        </div>
      )}

      {byPerson.length === 0 ? (
        <Panel padded={false}>
          <EmptyState icon={ClipboardList} title="No chores yet"
            description="Add the people in the house, then give everyone their chores. Emerald can add chores from chat too."
            action={<>
              <Button icon={UserPlus} onClick={() => { setMemberForm({ name: '', icon: '🙂', photo_url: null, birthday: '', earns_coins: false }); setMemberDialog('new') }}>Add person</Button>
              <Button variant="primary" icon={Plus} onClick={() => openNew()}>Add chore</Button>
            </>} />
        </Panel>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          {byPerson.map(([name, personChores]) => {
            const done = personChores.filter(c => c.done_this_period).length
            return (
              <Panel key={name} padded={false}
                title={<span className="flex items-center gap-2.5">{memberOf(name) && <PersonAvatar name={name} icon={memberOf(name)!.icon} photo={memberOf(name)!.photo_url} size={30} />}{name}</span>}
                actions={personChores.length > 0
                  ? <Badge tone={done === personChores.length ? 'action' : 'neutral'}>{done} of {personChores.length} done</Badge>
                  : <Button size="sm" variant="ghost" icon={Plus} onClick={() => openNew(name === 'Anyone' ? '' : name)}>Add chore</Button>}>
                {personChores.length === 0 ? (
                  <p className="px-4 py-3 text-sm text-muted">No chores yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {personChores.map(chore => {
                      const isDone = chore.done_this_period
                      return (
                        <li key={chore.id} className="group flex items-center gap-3 px-4 py-2.5">
                          <button type="button" onClick={() => toggle(chore)} aria-pressed={isDone}
                            aria-label={isDone ? `Undo ${chore.title}` : `Mark ${chore.title} done`}
                            className={cn('relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 transition-colors before:absolute before:-inset-2.5 before:content-[\'\']',
                              isDone ? 'border-action bg-action text-action-on' : 'border-muted/50 hover:border-action')}>
                            {isDone && <Check size={14} strokeWidth={3} aria-hidden />}
                          </button>
                          <span className="w-6 text-center text-xl leading-none" aria-hidden>{chore.icon || '🧹'}</span>
                          <div className="min-w-0 flex-1">
                            <p className={cn('truncate text-sm font-medium', isDone ? 'text-muted line-through' : 'text-ink')}>{chore.title}</p>
                            <p className="truncate text-xs text-muted">
                              {FREQ_LABEL[chore.frequency]}
                              {(chore.frequency === 'weekly' || chore.frequency === 'biweekly') && chore.day_of_week != null && `, ${DAYS[chore.day_of_week]}`}
                              {chore.part && chore.part !== 'anytime' && ` · ${PART_LABEL[chore.part]}`}
                              {chore.rotation && chore.rotation.length > 1 && ` · taking turns`}
                              {!!chore.steps?.length && ` · ${chore.steps.length} steps`}
                              {!!chore.coins && ` · ${coinWord(chore.coins)}`}
                              {chore.habit && !!chore.streak && ` · 🔥 ${chore.streak}`}
                              {chore.override_active && ` (covering for ${chore.original_assigned_to || 'anyone'})`}
                              {isDone && chore.last_completed_by && `. Done by ${chore.last_completed_by}`}
                            </p>
                          </div>
                          <Menu label={`${chore.title} options`}
                            trigger={<IconButton icon={MoreHorizontal} label={`${chore.title} options`} size="sm" />}
                            items={[
                              { label: 'Edit', icon: Pencil, onSelect: () => openEdit(chore) },
                              { label: 'Hand to someone else', icon: ArrowLeftRight, onSelect: () => { setReassign(chore); setReassignScope('period') } },
                              { separator: true },
                              { label: 'Delete', icon: Trash2, danger: true, onSelect: () => setRemoving(chore) },
                            ]} />
                        </li>
                      )
                    })}
                  </ul>
                )}
              </Panel>
            )
          })}
        </div>
      )}

      <RewardsPanel key={rewardsKey} members={members} onChanged={() => getPastChores().then(setPast).catch(() => {})} />

      {past.length > 0 && (
        <Panel className="mt-6" padded={false}
          title={<span className="flex items-center gap-2"><History size={16} className="text-muted" aria-hidden />History</span>}
          actions={<Button size="sm" variant="ghost" icon={Trash2} onClick={() => setClearing(true)}>Clear history</Button>}>
          <ul className="divide-y divide-line">
            {(showAllPast ? past : past.slice(0, 8)).map(p => (
              <li key={p.id} className="group flex items-center gap-3 px-4 py-2 text-sm">
                <span className="w-6 text-center leading-none" aria-hidden>{p.icon || '✅'}</span>
                <span className="min-w-0 flex-1 truncate text-ink">{p.title}</span>
                {p.completed_by && <span className="text-ui text-muted">{p.completed_by}</span>}
                {!!p.coins && <span className="text-ui text-honey tnum">+{p.coins}</span>}
                <span className="w-28 text-right text-ui text-muted tnum">
                  {/* completed_at is naive UTC from the backend — pin it so local rendering is right */}
                  {new Date(p.completed_at.endsWith('Z') ? p.completed_at : p.completed_at + 'Z')
                    .toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                </span>
                <IconButton icon={Pencil} label={`Rename ${p.title}`} size="sm" onClick={() => setRenaming({ id: p.chore_id, title: p.title })}
                  className="opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:focus:opacity-100" />
                <IconButton icon={RotateCcw} label={p.coins ? "It wasn't done: undo this check-off and take its coins back" : "It wasn't done: undo this check-off"} size="sm" onClick={() => restore(p)}
                  className="opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:focus:opacity-100" />
              </li>
            ))}
          </ul>
          {past.length > 8 && (
            <div className="border-t border-line px-4 py-2">
              <Button size="sm" variant="ghost" onClick={() => setShowAllPast(s => !s)}>{showAllPast ? 'Show fewer' : `Show all ${past.length}`}</Button>
            </div>
          )}
        </Panel>
      )}

      {/* Add / edit chore */}
      <Dialog open={!!choreDialog} onClose={() => setChoreDialog(null)} size="sm" title={choreDialog === 'new' ? 'Add chore' : 'Edit chore'}
        footer={<>
          <Button variant="ghost" onClick={() => setChoreDialog(null)}>Cancel</Button>
          <Button variant="primary" loading={saving} onClick={saveChore}>{choreDialog === 'new' ? 'Add chore' : 'Save changes'}</Button>
        </>}>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); saveChore() }}>
          <div className="flex items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-ui font-medium text-ink">Icon</span>
              <EmojiPicker value={form.icon} onChange={v => setForm(f => ({ ...f, icon: v }))} />
            </div>
            <Field label="Chore" required className="flex-1">
              <Input autoFocus value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="Take out the trash" />
            </Field>
          </div>
          <div className="space-y-2">
            <Tabs label="Whose job" value={form.who} onChange={v => setForm(f => ({ ...f, who: v }))}
              tabs={[
                { id: 'one', label: 'One person' },
                { id: 'turns', label: 'Take turns' },
                ...(choreDialog === 'new' ? [{ id: 'each' as WhoMode, label: 'Each does it' }] : []),
              ]} />
            {form.who === 'one' ? (
              <Select aria-label="Whose job" value={form.assigned_to} onChange={e => setForm(f => ({ ...f, assigned_to: e.target.value }))}>
                <option value="">Anyone</option>
                {members.map(m => <option key={m.id} value={m.name}>{m.icon || '🙂'} {m.name}</option>)}
              </Select>
            ) : (
              <div>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={form.who === 'turns' ? 'Who takes turns, in order' : 'Who each does it'}>
                  {members.map(m => {
                    const n = form.picked.indexOf(m.name)
                    return (
                      <button key={m.id} type="button" aria-pressed={n >= 0}
                        onClick={() => setForm(f => ({ ...f, picked: n >= 0 ? f.picked.filter(x => x !== m.name) : [...f.picked, m.name] }))}
                        className={cn('flex h-10 items-center gap-1.5 rounded-full border px-3 text-sm',
                          n >= 0 ? 'border-transparent bg-action text-action-on' : 'border-line bg-surface text-ink hover:border-muted/50')}>
                        {form.who === 'turns' && n >= 0 ? <b className="tnum">{n + 1}</b> : <span aria-hidden>{m.icon || '🙂'}</span>}{m.name}
                      </button>
                    )
                  })}
                </div>
                <p className="mt-1.5 text-xs text-muted">
                  {form.who === 'turns' ? 'They swap each time it comes round, in the order you tap them.' : 'Everyone picked gets their own copy of this chore.'}
                </p>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="How often" className={weekly ? undefined : 'col-span-2'}>
              <Select value={form.frequency} onChange={e => setForm(f => ({ ...f, frequency: e.target.value }))}>
                {Object.entries(FREQ_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
            </Field>
            {weekly && (
              <Field label="Day">
                <Select value={form.day_of_week} onChange={e => setForm(f => ({ ...f, day_of_week: e.target.value }))}>
                  <option value="">Any day</option>
                  {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                </Select>
              </Field>
            )}
          </div>
          <Field label="Part of the day" hint="The kitchen wall groups chores this way and shows what's due now.">
            <Select value={form.part} onChange={e => setForm(f => ({ ...f, part: e.target.value as ChorePart }))}>
              {PARTS.map(p => <option key={p} value={p}>{PART_LABEL[p]}</option>)}
            </Select>
          </Field>
          <Field label="Steps (optional)" hint="One per line. Ticking the last step checks the chore off.">
            <Textarea rows={3} value={form.steps} placeholder={'Pillow on top\nBlanket straight'} onChange={e => setForm(f => ({ ...f, steps: e.target.value }))} />
          </Field>
          <div className="grid grid-cols-2 items-end gap-3">
            <Field label="Coins it earns" hint="Only for people who collect coins.">
              <Input type="number" inputMode="numeric" min={0} max={100} value={form.coins} onChange={e => setForm(f => ({ ...f, coins: e.target.value }))} />
            </Field>
            <label className="flex h-10 items-center gap-2 text-sm text-ink">
              <input type="checkbox" className="h-5 w-5 accent-[rgb(var(--action))]" checked={form.habit} onChange={e => setForm(f => ({ ...f, habit: e.target.checked }))} />
              Keep a streak 🔥
            </label>
          </div>
          <button type="submit" hidden />
        </form>
      </Dialog>

      {/* Hand off */}
      <Dialog open={!!reassign} onClose={() => setReassign(null)} size="sm" title={`Hand off ${reassign?.title ?? ''}`}>
        {reassign && (
          <div className="space-y-4">
            <Tabs label="How long" value={reassignScope} onChange={setReassignScope}
              tabs={[
                { id: 'period', label: `Just this ${reassign.frequency === 'daily' ? 'day' : reassign.frequency === 'monthly' ? 'month' : 'week'}` },
                { id: 'permanent', label: 'From now on' },
              ]} />
            <div className="space-y-1.5">
              {members.filter(m => m.name !== reassign.assigned_to).map(m => (
                <button key={m.id} type="button" onClick={() => doReassign(m.name)}
                  className="flex w-full items-center gap-2.5 rounded-control border border-line px-3 py-2.5 text-sm text-ink hover:border-action">
                  <span aria-hidden>{m.icon || '🙂'}</span>{m.name}
                </button>
              ))}
              {reassignScope === 'permanent' && reassign.assigned_to && (
                <button type="button" onClick={() => doReassign('')}
                  className="flex w-full items-center gap-2.5 rounded-control border border-line px-3 py-2.5 text-sm text-muted hover:border-action hover:text-ink">
                  Anyone
                </button>
              )}
              {members.length === 0 && <p className="text-sm text-muted">Add family members first.</p>}
            </div>
          </div>
        )}
      </Dialog>

      {/* Rename (from history) */}
      <Dialog open={!!renaming} onClose={() => setRenaming(null)} size="sm" title="Rename chore"
        footer={<>
          <Button variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
          <Button variant="primary" onClick={async () => {
            if (!renaming?.title.trim()) return
            try { await updateChore(renaming.id, { title: renaming.title.trim() }); toast.success('Chore renamed'); setRenaming(null); load() }
            catch (e) { toast.error(errorText(e)) }
          }}>Rename</Button>
        </>}>
        {renaming && <Field label="Name"><Input autoFocus value={renaming.title} onChange={e => setRenaming({ ...renaming, title: e.target.value })} /></Field>}
      </Dialog>

      {/* Family member */}
      <Dialog open={!!memberDialog} onClose={() => setMemberDialog(null)} size="sm" title={memberDialog === 'new' ? 'Add person' : 'Edit person'}
        footer={<>
          <Button variant="ghost" onClick={() => setMemberDialog(null)}>Cancel</Button>
          <Button variant="primary" onClick={saveMember}>{memberDialog === 'new' ? 'Add person' : 'Save changes'}</Button>
        </>}>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); saveMember() }}>
          <div className="flex items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-ui font-medium text-ink">Icon</span>
              <EmojiPicker value={memberForm.icon} onChange={v => setMemberForm(f => ({ ...f, icon: v }))} />
            </div>
            <Field label="Name" required className="flex-1">
              <Input autoFocus value={memberForm.name} onChange={e => setMemberForm(f => ({ ...f, name: e.target.value }))} />
            </Field>
          </div>
          <Field label="Birthday (optional)" hint="Shows a countdown on the kitchen display in the two months before.">
            <Input type="date" value={memberForm.birthday} max={new Date().toISOString().slice(0, 10)}
              onChange={e => setMemberForm(f => ({ ...f, birthday: e.target.value }))} />
          </Field>
          <PhotoPicker shape="round" label="Photo (optional)" value={memberForm.photo_url}
            onChange={url => setMemberForm(f => ({ ...f, photo_url: url }))} />
          <label className="flex items-start gap-2.5 text-sm text-ink">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[rgb(var(--action))]" checked={memberForm.earns_coins}
              onChange={e => setMemberForm(f => ({ ...f, earns_coins: e.target.checked }))} />
            <span>Collects coins<span className="block text-xs text-muted">Chores pay them coins to spend in the family reward shop.</span></span>
          </label>
          <button type="submit" hidden />
        </form>
      </Dialog>

      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} confirmLabel="Delete chore"
        title={`Delete ${removing?.title}?`} description="It's removed from the chart along with its history."
        onConfirm={async () => {
          try { await deleteChore(removing!.id); toast.success('Chore deleted'); load() } catch (e) { toast.error(errorText(e)) }
        }} />
      <ConfirmDialog open={!!removingMember} onClose={() => setRemovingMember(null)} confirmLabel="Remove"
        title={`Remove ${removingMember?.name} from the family?`} description="Their chores stay assigned to their name."
        onConfirm={async () => {
          try { await deleteFamilyMember(removingMember!.id); load() } catch (e) { toast.error(errorText(e)) }
        }} />
      <ConfirmDialog open={clearing} onClose={() => setClearing(false)} confirmLabel="Clear history"
        title="Clear the chore history?" description="Finished one-time chores are removed for good."
        onConfirm={async () => {
          try { await clearPastChores(); toast.success('History cleared'); load() } catch (e) { toast.error(errorText(e)) }
        }} />
    </Page>
  )
}
