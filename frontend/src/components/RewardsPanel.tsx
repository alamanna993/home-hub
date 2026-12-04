import { useEffect, useState } from 'react'
import { Coins, Gift, Pencil, Plus, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  addReward, decideReward, editReward, errorText, getRewards, giveCoins, removeReward,
  type FamilyMember, type Reward, type RewardShop,
} from '../lib/api'
import { coinWord } from '../lib/chores'
import EmojiPicker from './EmojiPicker'
import PersonAvatar from './PersonAvatar'
import { Badge, Button, ConfirmDialog, Dialog, Field, IconButton, Input, Panel } from './ui'

/** The grown-ups' side of the reward shop: requests to answer, everyone's coins, and what's in the shop. */
export default function RewardsPanel({ members, onChanged }: { members: FamilyMember[]; onChanged?: () => void }) {
  const [shop, setShop] = useState<RewardShop | null>(null)
  const [editing, setEditing] = useState<Reward | 'new' | null>(null)
  const [form, setForm] = useState({ title: '', icon: '🎁', cost: '10' })
  const [removing, setRemoving] = useState<Reward | null>(null)
  const [giving, setGiving] = useState<{ member_id: number; name: string } | null>(null)
  const [give, setGive] = useState({ amount: '1', reason: '' })
  const [busy, setBusy] = useState<number | null>(null)

  const load = () => getRewards().then(setShop).catch(() => {})
  useEffect(() => { load() }, [])

  if (!shop) return null
  const earners = shop.balances
  const memberOf = (id: number) => members.find(m => m.id === id)

  if (!earners.length && !shop.rewards.length) {
    return (
      <Panel className="mt-6" title={<span className="flex items-center gap-2"><Gift size={16} className="text-honey" aria-hidden />Rewards</span>}>
        <p className="text-sm text-muted">
          Chores can pay coins that the kids spend in a family reward shop. To start, tap a person above, choose Edit and turn on
          <b className="font-semibold text-ink"> Collects coins</b>. Then give chores a number of coins and add a few rewards here.
        </p>
        <Button className="mt-3" size="sm" icon={Plus} onClick={() => { setForm({ title: '', icon: '🎁', cost: '10' }); setEditing('new') }}>Add a reward</Button>
        {dialogs()}
      </Panel>
    )
  }

  async function decide(id: number, yes: boolean) {
    setBusy(id)
    try {
      const r = await decideReward(id, yes)
      toast.success(yes ? `Said yes to ${r.member}: ${r.title}` : `Not now. ${r.member} got ${coinWord(r.cost)} back`)
      load(); onChanged?.()
    } catch (e) { toast.error(errorText(e)); load() } finally { setBusy(null) }
  }

  async function saveReward() {
    const cost = Math.round(Number(form.cost))
    if (!form.title.trim()) { toast.error('Give the reward a name'); return }
    if (!(cost >= 1)) { toast.error('The cost is at least 1 coin'); return }
    try {
      if (editing === 'new') await addReward({ title: form.title.trim(), icon: form.icon, cost })
      else if (editing) await editReward(editing.id, { title: form.title.trim(), icon: form.icon, cost })
      setEditing(null); load()
    } catch (e) { toast.error(errorText(e)) }
  }

  async function saveGive(sign: 1 | -1) {
    if (!giving) return
    const amount = Math.round(Number(give.amount)) * sign
    if (!amount) { toast.error('How many coins?'); return }
    try {
      const r = await giveCoins(giving.member_id, amount, give.reason.trim() || undefined)
      toast.success(`${giving.name} has ${coinWord(r.coins)} now`)
      setGiving(null); load()
    } catch (e) { toast.error(errorText(e)) }
  }

  function dialogs() {
    return (
      <>
        <Dialog open={!!editing} onClose={() => setEditing(null)} size="sm" title={editing === 'new' ? 'Add a reward' : 'Edit reward'}
          footer={<>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" onClick={saveReward}>{editing === 'new' ? 'Add to the shop' : 'Save'}</Button>
          </>}>
          <form className="space-y-4" onSubmit={e => { e.preventDefault(); saveReward() }}>
            <div className="flex items-end gap-3">
              <div className="flex flex-col gap-1.5">
                <span className="text-ui font-medium text-ink">Icon</span>
                <EmojiPicker value={form.icon} onChange={v => setForm(f => ({ ...f, icon: v }))} />
              </div>
              <Field label="Reward" required className="flex-1">
                <Input autoFocus value={form.title} maxLength={120} placeholder="Ice cream after dinner" onChange={e => setForm(f => ({ ...f, title: e.target.value }))} />
              </Field>
            </div>
            <Field label="Costs (coins)">
              <Input type="number" inputMode="numeric" min={1} max={1000} value={form.cost} onChange={e => setForm(f => ({ ...f, cost: e.target.value }))} />
            </Field>
            <button type="submit" hidden />
          </form>
        </Dialog>
        <Dialog open={!!giving} onClose={() => setGiving(null)} size="sm" title={`Coins for ${giving?.name ?? ''}`}
          footer={<>
            <Button variant="ghost" onClick={() => saveGive(-1)}>Take away</Button>
            <Button variant="primary" onClick={() => saveGive(1)}>Give</Button>
          </>}>
          <div className="space-y-4">
            <Field label="How many">
              <Input autoFocus type="number" inputMode="numeric" min={1} max={1000} value={give.amount} onChange={e => setGive(g => ({ ...g, amount: e.target.value }))} />
            </Field>
            <Field label="What for (optional)">
              <Input value={give.reason} maxLength={200} placeholder="Helped Grandma" onChange={e => setGive(g => ({ ...g, reason: e.target.value }))} />
            </Field>
          </div>
        </Dialog>
        <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} confirmLabel="Remove"
          title={`Remove ${removing?.title} from the shop?`} description="Requests already made for it can still be answered."
          onConfirm={async () => { try { await removeReward(removing!.id); load() } catch (e) { toast.error(errorText(e)) } }} />
      </>
    )
  }

  return (
    <Panel className="mt-6" padded={false}
      title={<span className="flex items-center gap-2"><Gift size={16} className="text-honey" aria-hidden />Rewards</span>}
      actions={shop.waiting.length > 0 ? <Badge tone="warn">{shop.waiting.length} waiting</Badge> : undefined}>
      {shop.waiting.length > 0 && (
        <div className="border-b border-line px-4 py-3">
          <h3 className="mb-2 text-sm font-semibold text-ink">Waiting for you</h3>
          <ul className="space-y-2">
            {shop.waiting.map(q => {
              const m = memberOf(q.member_id)
              return (
                <li key={q.id} className="flex flex-wrap items-center gap-2.5 rounded-control border border-line p-2.5">
                  {m && <PersonAvatar name={m.name} icon={m.icon} photo={m.photo_url} size={32} />}
                  <span className="min-w-0 flex-1 text-sm text-ink">
                    <b>{q.member}</b> asked for {q.icon} {q.title}
                    <span className="block text-xs text-muted">{coinWord(q.cost)}, held until you answer</span>
                  </span>
                  {shop.can_decide ? (
                    <span className="flex gap-2">
                      <Button size="sm" variant="primary" loading={busy === q.id} onClick={() => decide(q.id, true)}>Say yes</Button>
                      <Button size="sm" onClick={() => decide(q.id, false)} disabled={busy === q.id}>Not now</Button>
                    </span>
                  ) : <span className="text-xs text-muted">A grown-up answers from their own phone</span>}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <div className="grid gap-0 md:grid-cols-2 md:divide-x md:divide-line">
        <div className="px-4 py-3">
          <h3 className="mb-1 text-sm font-semibold text-ink">Coins</h3>
          {earners.length === 0 && <p className="text-sm text-muted">Nobody collects coins yet. Edit a person and turn on Collects coins.</p>}
          <ul className="divide-y divide-line">
            {earners.map(b => (
              <li key={b.member_id} className="flex items-center gap-2.5 py-2">
                <PersonAvatar name={b.name} icon={b.icon ?? undefined} photo={b.photo_url} size={30} />
                <span className="flex-1 text-sm text-ink">{b.name}</span>
                <span className="flex items-center gap-1 text-sm font-semibold text-ink tnum"><Coins size={15} className="text-honey" aria-hidden />{b.coins}</span>
                {shop.can_decide && (
                  <Button size="sm" variant="ghost" onClick={() => { setGive({ amount: '1', reason: '' }); setGiving({ member_id: b.member_id, name: b.name }) }}>Give or take</Button>
                )}
              </li>
            ))}
          </ul>
        </div>
        <div className="border-t border-line px-4 py-3 md:border-t-0">
          <div className="mb-1 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">The shop</h3>
            {shop.can_decide && <Button size="sm" variant="ghost" icon={Plus} onClick={() => { setForm({ title: '', icon: '🎁', cost: '10' }); setEditing('new') }}>Add</Button>}
          </div>
          {shop.rewards.length === 0 && <p className="text-sm text-muted">Nothing in the shop yet. Add a few things the kids can save up for.</p>}
          <ul className="divide-y divide-line">
            {shop.rewards.map(r => (
              <li key={r.id} className="group flex items-center gap-2.5 py-1.5">
                <span className="w-7 text-center text-xl leading-none" aria-hidden>{r.icon || '🎁'}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-ink">{r.title}</span>
                <span className="flex items-center gap-1 text-sm text-muted tnum"><Coins size={14} className="text-honey" aria-hidden />{r.cost}</span>
                {shop.can_decide && <>
                  <IconButton icon={Pencil} size="sm" label={`Edit ${r.title}`}
                    onClick={() => { setForm({ title: r.title, icon: r.icon || '🎁', cost: String(r.cost) }); setEditing(r) }} />
                  <IconButton icon={Trash2} size="sm" label={`Remove ${r.title}`} onClick={() => setRemoving(r)} />
                </>}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {shop.recent.length > 0 && (
        <div className="border-t border-line px-4 py-2.5 text-xs text-muted">
          {shop.recent.slice(0, 4).map(q => (
            <p key={q.id}>{q.status === 'yes' ? '✓' : '↩'} {q.member}: {q.title} {q.status === 'yes' ? `(yes from ${q.decided_by})` : '(not now, coins back)'}</p>
          ))}
        </div>
      )}
      {dialogs()}
    </Panel>
  )
}
