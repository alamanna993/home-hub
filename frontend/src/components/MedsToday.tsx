import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { Check, ChevronRight, Pill, Plus } from 'lucide-react'
import { errorText, getMeds, takeMed, undoMed, type MedDose, type Medicine, type MedsData } from '../lib/api'
import { formatTime, getUse24 } from '../lib/time'
import { cn } from '../lib/utils'

/** "just now", "40 min ago", "3 h ago", "2 days ago" (server times are UTC) */
export function medAgo(iso: string | null) {
  if (!iso) return ''
  const min = Math.round((Date.now() - new Date(iso.endsWith('Z') ? iso : iso + 'Z').getTime()) / 60_000)
  if (min < 2) return 'just now'
  if (min < 90) return `${min} min ago`
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`
  return `${Math.floor(min / 1440)} days ago`
}

const nowHM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

/** Today's vitamins and medicine: tap to mark taken, grouped by time. On the Me page, and at the top of the Meds page. */
export default function MedsToday({ onPage = false, data: given, onChanged }: {
  /** on the Meds page itself: no "Manage" link, and an empty list says so instead of linking */
  onPage?: boolean
  data?: MedsData | null
  onChanged?: (d: MedsData) => void
}) {
  const [own, setOwn] = useState<MedsData | null>(null)
  const data = given !== undefined ? given : own
  const [busy, setBusy] = useState<string | null>(null)
  const load = useCallback(() => { getMeds().then(setOwn).catch(() => {}) }, [])
  useEffect(() => { if (given === undefined) load() }, [given, load])

  const set = (today: MedDose[], med?: Medicine) => {
    if (!data) return
    const next = { ...data, today, medicines: med ? data.medicines.map(m => (m.id === med.id ? med : m)) : data.medicines }
    if (given === undefined) setOwn(next)
    onChanged?.(next)
  }

  async function tap(d: MedDose) {
    const key = `${d.medicine_id}-${d.slot}`
    setBusy(key)
    try {
      const r = d.status ? await undoMed(d.medicine_id, d.slot) : await takeMed(d.medicine_id, d.slot)
      set(r.today, r.medicine)
      if (!d.status && r.medicine.low) toast(`${r.medicine.name}: ${r.medicine.stock} left. Time to refill.`, { icon: '💊' })
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(null) }
  }
  async function takeAll(list: MedDose[]) {
    setBusy(list[0].slot)
    try {
      let last: Awaited<ReturnType<typeof takeMed>> | null = null
      const meds: Medicine[] = []
      for (const d of list) { last = await takeMed(d.medicine_id, d.slot); meds.push(last.medicine) }
      if (last && data) {
        const next = { ...data, today: last.today, medicines: data.medicines.map(m => meds.find(x => x.id === m.id) ?? m) }
        if (given === undefined) setOwn(next)
        onChanged?.(next)
      }
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(null) }
  }
  async function asNeeded(m: Medicine) {
    setBusy(`n-${m.id}`)
    try { const r = await takeMed(m.id); set(r.today, r.medicine); toast.success(`${m.name} logged`) }
    catch (e) { toast.error(errorText(e)) } finally { setBusy(null) }
  }

  const groups = useMemo(() => {
    const out: { slot: string; items: MedDose[] }[] = []
    for (const d of data?.today ?? []) {
      const g = out.find(x => x.slot === d.slot)
      if (g) g.items.push(d); else out.push({ slot: d.slot, items: [d] })
    }
    return out
  }, [data])

  if (!data) return null
  const active = data.medicines.filter(m => !m.paused)
  if (!active.length) {
    if (onPage) return null
    return (
      <Link to="/meds" className="flex min-h-12 items-center gap-2 rounded-panel border border-dashed border-line px-4 text-base font-medium text-action">
        <Plus size={18} aria-hidden /> Add your vitamins or medicine
      </Link>
    )
  }
  const prn = active.filter(m => m.as_needed)
  const low = active.filter(m => m.low)
  const taken = data.today.filter(d => d.status === 'taken').length
  const clock = nowHM()
  const use24 = getUse24()

  return (
    <section aria-labelledby="meds-today" className="rounded-panel border border-line bg-surface p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="meds-today" className="flex items-center gap-2 text-lg font-semibold text-ink">
          <Pill size={20} aria-hidden className="text-action" /> {onPage ? 'Today' : 'Vitamins & medicine'}
        </h2>
        {data.today.length > 0 && <span className="text-base font-medium text-muted">{taken} of {data.today.length}</span>}
      </div>

      {groups.length === 0 && prn.length > 0 && <p className="pb-1 text-base text-muted">Nothing set for today.</p>}

      {groups.map(g => {
        const open = g.items.filter(d => !d.status)
        const due = open.length > 0 && g.slot <= clock
        return (
          <div key={g.slot} className="pt-2">
            <div className="flex min-h-9 items-center justify-between gap-2">
              <h3 className={cn('text-sm font-semibold uppercase tracking-wide', due ? 'text-honey' : 'text-muted')}>
                {formatTime(g.slot, use24)}{due && <span className="ml-2 rounded-full bg-honey/15 px-2 py-0.5 normal-case tracking-normal">Due</span>}
              </h3>
              {open.length > 1 && (
                <button type="button" disabled={!!busy} onClick={() => takeAll(open)}
                  className="min-h-9 rounded-full px-3 text-sm font-semibold text-action active:bg-action/10 disabled:opacity-50">Took them all</button>
              )}
            </div>
            <ul className="space-y-2">
              {g.items.map(d => {
                const key = `${d.medicine_id}-${d.slot}`
                return (
                  <li key={key}>
                    <button type="button" role="checkbox" aria-checked={d.status === 'taken'} disabled={busy === key} onClick={() => tap(d)}
                      aria-label={`${d.name}${d.dose ? `, ${d.dose}` : ''} at ${formatTime(d.slot, use24)}${d.status === 'skipped' ? ', skipped' : ''}`}
                      className={cn('flex min-h-14 w-full items-center gap-3 rounded-panel border px-3 text-left',
                        d.status === 'taken' ? 'border-emerald/40 bg-emerald/[0.08]' : d.status === 'skipped' ? 'border-line bg-canvas opacity-70'
                          : due ? 'border-honey/50 bg-honey/[0.07] active:bg-ink/[0.05]' : 'border-line bg-canvas active:bg-ink/[0.05]')}>
                      <span className="w-8 text-center text-2xl" aria-hidden>{d.kind === 'medicine' ? '💊' : '🌿'}</span>
                      <span className="min-w-0 flex-1">
                        <span className={cn('block truncate text-base font-medium', d.status ? 'text-muted line-through' : 'text-ink')}>{d.name}</span>
                        {(d.dose || d.note || d.status === 'skipped') && (
                          <span className="block truncate text-sm text-muted">{[d.status === 'skipped' && 'Skipped', d.dose, d.note].filter(Boolean).join(' · ')}</span>
                        )}
                      </span>
                      <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2',
                        d.status === 'taken' ? 'border-emerald bg-emerald text-emerald-on' : 'border-muted/60')}>
                        {d.status === 'taken' && <Check size={18} strokeWidth={3} aria-hidden />}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}

      {prn.length > 0 && (
        <div className="pt-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">When needed</h3>
          <ul>
            {prn.map(m => (
              <li key={m.id} className="flex min-h-14 items-center gap-3 border-b border-line py-1.5 last:border-0">
                <span className="w-8 text-center text-2xl" aria-hidden>{m.kind === 'medicine' ? '💊' : '🌿'}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-medium text-ink">{m.name}</span>
                  <span className="block truncate text-sm text-muted">
                    {[m.dose, m.last_taken && `last one ${medAgo(m.last_taken)}`].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <button type="button" disabled={busy === `n-${m.id}`} onClick={() => asNeeded(m)}
                  className="min-h-11 shrink-0 rounded-full border-2 border-line bg-surface px-4 text-base font-semibold text-ink active:bg-ink/[0.05] disabled:opacity-50">
                  Took one
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {low.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-control bg-honey/10 px-3 py-2 text-base text-ink">
          {low.map(m => <li key={m.id}><span className="font-semibold">{m.name}</span>: {m.stock} left, time to refill</li>)}
        </ul>
      )}

      {!onPage && (
        <Link to="/meds" className="mt-2 flex min-h-11 items-center justify-center gap-1 text-base font-medium text-action">
          Manage <ChevronRight size={18} aria-hidden />
        </Link>
      )}
    </section>
  )
}
