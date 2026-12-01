import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { ArrowLeft, Plus, Search, Trash2 } from 'lucide-react'
import { Button, Field, IconButton, Input, SlideOver } from '../ui'
import { errorText } from '../../lib/api'
import {
  addCustomWorkout, addWorkout, deleteCustomWorkout, estimateWorkout, getWorkoutCatalog, KM_PER_MI, showMinutes,
  updateWorkout, type CustomWorkout, type Intensity, type Units, type WorkoutActivity, type WorkoutCatalog,
  type WorkoutEntry,
} from '../../lib/diary'
import { cn } from '../../lib/utils'

const MINUTE_CHIPS = [15, 30, 45, 60, 90]
const LEVELS: { id: Intensity; label: string }[] = [{ id: 'easy', label: 'Easy' }, { id: 'moderate', label: 'Moderate' }, { id: 'hard', label: 'Hard' }]
const OWN_LEVELS: { label: string; met: number }[] = [{ label: 'Light', met: 3 }, { label: 'Moderate', met: 5 }, { label: 'Hard', met: 8 }]
const num = (s: string) => (s.trim() === '' ? null : Number(s))
/** Same formula as the server, for the hint beside each workout in the list (the saved number comes from the server) */
const hint = (met: number, kg: number | null, minutes = 30) => Math.round((Math.max(met, 1) - 1) * (kg || 70) * (minutes / 60))

type Picked = { kind: 'preset'; a: WorkoutActivity } | { kind: 'custom'; c: CustomWorkout }

/** Log a workout: pick one from the list (or your own), say how long, and the calories are worked out. Editable. */
export default function WorkoutSheet({ open, onClose, day, units, editing, onSaved }: {
  open: boolean; onClose: () => void; day: string; units: Units; editing: WorkoutEntry | null; onSaved: () => void
}) {
  const [catalog, setCatalog] = useState<WorkoutCatalog | null>(null)
  const [q, setQ] = useState('')
  const [group, setGroup] = useState<string>('all')
  const [picked, setPicked] = useState<Picked | null>(null)
  const [making, setMaking] = useState(false)

  useEffect(() => {
    if (!open) return
    setQ(''); setGroup('all'); setMaking(false); setPicked(null)
    getWorkoutCatalog().then(setCatalog).catch(e => toast.error(errorText(e)))
  }, [open])

  // Changing a logged workout goes straight to its details
  const all = useMemo(() => (catalog?.categories ?? []).flatMap(g => g.activities), [catalog])
  useEffect(() => {
    if (!open || !editing || !catalog) return
    const a = editing.activity ? all.find(x => x.key === editing.activity) : null
    const c = editing.custom_id ? catalog.custom.find(x => x.id === editing.custom_id) : null
    if (a) setPicked({ kind: 'preset', a })
    else if (c) setPicked({ kind: 'custom', c })
    else setPicked({ kind: 'custom', c: { id: 0, name: editing.name, met: editing.met ?? 4, minutes: editing.minutes, emoji: editing.emoji } })
  }, [open, editing, catalog, all])

  const title = making ? 'Make your own workout' : picked ? (editing ? 'Change workout' : 'Add workout') : 'Add workout'
  return (
    <SlideOver open={open} onClose={onClose} width={460} title={title}
      description={!picked && !making ? 'Calories are worked out from what you did, for how long, and your weight. You can change them.' : undefined}>
      <div className="p-4">
        {!catalog ? (
          <p className="text-ui text-muted">Loading workouts…</p>
        ) : making ? (
          <MakeOwn onBack={() => setMaking(false)} onMade={c => {
            setCatalog(cat => cat && { ...cat, custom: [...cat.custom, c].sort((x, y) => x.name.localeCompare(y.name)) })
            setMaking(false); setPicked({ kind: 'custom', c })
          }} />
        ) : picked ? (
          <Details picked={picked} day={day} units={units} editing={editing} weightAssumed={catalog.weight_assumed}
            recent={catalog.recent} onBack={editing ? undefined : () => setPicked(null)}
            onSaved={() => { onSaved(); onClose() }} />
        ) : (
          <Picker catalog={catalog} q={q} setQ={setQ} group={group} setGroup={setGroup} onPick={setPicked}
            onMake={() => setMaking(true)}
            onRemoveOwn={async c => {
              try {
                await deleteCustomWorkout(c.id)
                setCatalog(cat => cat && { ...cat, custom: cat.custom.filter(x => x.id !== c.id) })
                toast.success(`Removed ${c.name} from your workouts`)
              } catch (e) { toast.error(errorText(e)) }
            }} />
        )}
      </div>
    </SlideOver>
  )
}

function Row({ emoji, name, sub, onClick, extra }: { emoji: string; name: string; sub: string; onClick: () => void; extra?: React.ReactNode }) {
  return (
    <li className="flex items-center gap-1">
      <button type="button" onClick={onClick}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-control px-2 py-2 text-left hover:bg-ink/[0.05] focus-visible:outline focus-visible:outline-2 focus-visible:outline-action">
        <span aria-hidden className="w-7 shrink-0 text-center text-xl">{emoji}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-ink">{name}</span>
          <span className="block truncate text-xs text-muted tnum">{sub}</span>
        </span>
      </button>
      {extra}
    </li>
  )
}

function Picker({ catalog, q, setQ, group, setGroup, onPick, onMake, onRemoveOwn }: {
  catalog: WorkoutCatalog; q: string; setQ: (s: string) => void; group: string; setGroup: (g: string) => void
  onPick: (p: Picked) => void; onMake: () => void; onRemoveOwn: (c: CustomWorkout) => void
}) {
  const kg = catalog.weight_kg
  const needle = q.trim().toLowerCase()
  const groups = catalog.categories
    .filter(g => group === 'all' || g.key === group)
    .map(g => ({ ...g, activities: needle ? g.activities.filter(a => [a.name, ...a.aliases].some(n => n.toLowerCase().includes(needle))) : g.activities }))
    .filter(g => g.activities.length)
  const own = catalog.custom.filter(c => !needle || c.name.toLowerCase().includes(needle))
  const byKey = (k: string | null) => catalog.categories.flatMap(g => g.activities).find(a => a.key === k)
  const recent = needle || group !== 'all' ? [] : catalog.recent
  const nothing = !groups.length && !own.length

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
        <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search workouts: run, bike, yoga, pickleball…"
          aria-label="Search workouts" className="pl-9" autoFocus />
      </div>
      <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1" role="group" aria-label="Workout groups">
        {[{ key: 'all', label: 'All' }, ...catalog.categories].map(g => (
          <button key={g.key} type="button" onClick={() => setGroup(g.key)} aria-pressed={group === g.key}
            className={cn('shrink-0 rounded-full border px-3 py-1 text-ui font-medium transition-colors',
              group === g.key ? 'border-action bg-action text-action-on' : 'border-line text-ink hover:border-ink/30')}>
            {g.label}
          </button>
        ))}
      </div>
      {catalog.weight_assumed && (
        <p className="rounded-control bg-honey/10 px-3 py-2 text-xs text-ink">
          No weight logged yet, so calories assume 70 kg (154 lb). Add your weight for numbers that fit you.
        </p>
      )}

      {recent.length > 0 && (
        <section>
          <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Recent</h3>
          <ul>
            {recent.map(r => {
              const a = byKey(r.activity)
              const c = r.custom_id ? catalog.custom.find(x => x.id === r.custom_id) : undefined
              if (!a && !c) return null
              return (
                <Row key={`${r.activity}-${r.custom_id}`} emoji={a?.emoji ?? c?.emoji ?? '💪'} name={r.name}
                  sub={`Last time ${showMinutes(r.minutes)}`}
                  onClick={() => onPick(a ? { kind: 'preset', a } : { kind: 'custom', c: c! })} />
              )
            })}
          </ul>
        </section>
      )}

      {(own.length > 0 || (!needle && group === 'all')) && (
        <section>
          <div className="mb-1 flex items-center justify-between">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted">Your own</h3>
            <Button size="sm" variant="ghost" icon={Plus} onClick={onMake}>Make your own</Button>
          </div>
          {own.length === 0 ? <p className="px-2 text-ui text-muted">A class, a sport or a routine of yours that isn't listed.</p> : (
            <ul>
              {own.map(c => (
                <Row key={c.id} emoji={c.emoji} name={c.name} sub={`About ${hint(c.met, kg)} kcal per 30 min`}
                  onClick={() => onPick({ kind: 'custom', c })}
                  extra={<IconButton icon={Trash2} size="sm" label={`Remove ${c.name} from your workouts`} onClick={() => onRemoveOwn(c)} />} />
              ))}
            </ul>
          )}
        </section>
      )}

      {groups.map(g => (
        <section key={g.key}>
          <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{g.label}</h3>
          <ul>
            {g.activities.map(a => (
              <Row key={a.key} emoji={a.emoji} name={a.name} sub={`About ${hint(a.met, kg)} kcal per 30 min`}
                onClick={() => onPick({ kind: 'preset', a })} />
            ))}
          </ul>
        </section>
      ))}
      {nothing && (
        <div className="space-y-2 px-2">
          <p className="text-ui text-muted">Nothing called “{q}”.</p>
          <Button icon={Plus} onClick={onMake}>Make “{q}” your own workout</Button>
        </div>
      )}
    </div>
  )
}

function Details({ picked, day, units, editing, weightAssumed, recent, onBack, onSaved }: {
  picked: Picked; day: string; units: Units; editing: WorkoutEntry | null; weightAssumed: boolean
  recent: WorkoutCatalog['recent']; onBack?: () => void; onSaved: () => void
}) {
  const a = picked.kind === 'preset' ? picked.a : null
  const c = picked.kind === 'custom' ? picked.c : null
  const last = recent.find(r => (a ? r.activity === a.key : r.custom_id === c?.id))
  const toUnits = (km: number | null | undefined) => (km ? String(Math.round((units === 'us' ? km / KM_PER_MI : km) * 100) / 100) : '')
  const [minutes, setMinutes] = useState(String(editing?.minutes ?? last?.minutes ?? c?.minutes ?? 30))
  const [distance, setDistance] = useState(toUnits(editing?.distance_km ?? null))
  const [level, setLevel] = useState<Intensity>(editing?.intensity ?? last?.intensity ?? 'moderate')
  const [own, setOwn] = useState(editing?.kcal_edited ? String(editing.kcal) : '')   // a number they typed
  const [est, setEst] = useState<{ kcal: number; speed?: number | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)

  const mins = num(minutes)
  const distKm = num(distance) != null ? (num(distance)! * (units === 'us' ? KM_PER_MI : 1)) : null
  const minutesOk = mins != null && Number.isFinite(mins) && mins >= 1 && mins <= 1440
  const distOk = distance.trim() === '' || (distKm != null && Number.isFinite(distKm) && distKm > 0 && distKm <= 500)

  // The worked-out number, live, from the same code that saves it
  useEffect(() => {
    if (!minutesOk || !distOk || (c && !c.id)) { setEst(null); return }
    const n = ++seq.current
    const t = setTimeout(() => {
      estimateWorkout({ activity: a?.key ?? null, custom_id: c?.id || null, minutes: mins!, distance_km: distKm,
        intensity: a?.levels ? level : null })
        .then(r => { if (n === seq.current) setEst({ kcal: r.kcal, speed: r.speed_kmh }) })
        .catch(() => { if (n === seq.current) setEst(null) })
    }, 250)
    return () => clearTimeout(t)
  }, [minutes, distance, level, a?.key, c?.id])   // eslint-disable-line react-hooks/exhaustive-deps

  const ownN = num(own)
  const kcal = ownN != null && Number.isFinite(ownN) ? ownN : est?.kcal ?? editing?.kcal ?? null
  const pace = est?.speed && distKm && mins   // from what they typed, not the rounded km/h
    ? `${Math.round((num(distance)! / (mins / 60)) * 10) / 10} ${units === 'us' ? 'mph' : 'km/h'}` : null

  async function save() {
    if (!minutesOk) { toast.error('Minutes between 1 and 1440'); return }
    if (!distOk) { toast.error("That distance doesn't look right"); return }
    if (ownN != null && (!Number.isFinite(ownN) || ownN < 0 || ownN > 10000)) { toast.error('Calories between 0 and 10000'); return }
    setBusy(true)
    try {
      const intensity = a?.levels ? level : null
      if (editing) {
        await updateWorkout(editing.id, {
          minutes: mins!, intensity, ...(distKm != null ? { distance_km: distKm } : { clear_distance: true }),
          ...(ownN != null ? { kcal: ownN } : { recalculate: true }),
        })
        toast.success('Workout changed')
      } else {
        const w = await addWorkout({ day, activity: a?.key ?? null, custom_id: c?.id || null, minutes: mins!, distance_km: distKm,
          intensity, kcal: ownN })
        toast.success(`${w.name}: ${w.kcal} kcal burned`)
      }
      onSaved()
    } catch (e) { toast.error(errorText(e, "Couldn't save that")) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        {onBack && <IconButton icon={ArrowLeft} label="Back to the list" onClick={onBack} />}
        <span aria-hidden className="text-2xl">{a?.emoji ?? c?.emoji ?? '💪'}</span>
        <h3 className="min-w-0 truncate text-base font-semibold text-ink">{a?.name ?? c?.name}</h3>
      </div>

      <div>
        <Field label="How long (minutes)">
          <Input inputMode="numeric" value={minutes} onChange={e => setMinutes(e.target.value)} />
        </Field>
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Quick lengths">
          {MINUTE_CHIPS.map(m => (
            <button key={m} type="button" onClick={() => setMinutes(String(m))} aria-pressed={num(minutes) === m}
              className={cn('rounded-full border px-3 py-1 text-ui font-medium tnum transition-colors',
                num(minutes) === m ? 'border-action bg-action text-action-on' : 'border-line text-ink hover:border-ink/30')}>
              {showMinutes(m)}
            </button>
          ))}
        </div>
      </div>

      {a?.distance && (
        <Field label={`Distance (${units === 'us' ? 'miles' : 'km'}, optional)`}
          hint={pace ? `That's ${pace}: calories follow your pace.` : 'Add it and the calories follow your pace.'}
          error={distOk ? undefined : "That distance doesn't look right"}>
          <Input inputMode="decimal" value={distance} onChange={e => setDistance(e.target.value)} placeholder={units === 'us' ? 'e.g. 1' : 'e.g. 5'} />
        </Field>
      )}

      {a?.levels && !(a.distance && distKm) && (
        <div>
          <p className="mb-1.5 text-ui font-medium text-ink">How hard</p>
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="How hard">
            {LEVELS.map(l => (
              <button key={l.id} type="button" role="radio" aria-checked={level === l.id} onClick={() => setLevel(l.id)}
                className={cn('rounded-control border-2 px-2 py-2 text-ui font-medium transition-colors',
                  level === l.id ? 'border-action bg-action/[0.15] text-ink' : 'border-line text-muted hover:border-ink/30')}>
                {l.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-panel border border-line bg-surface p-3">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-ui text-muted">Calories burned</p>
          <p className="tnum text-2xl font-semibold text-ink">{kcal == null ? '–' : Math.round(kcal)}<span className="ml-1 text-sm font-normal text-muted">kcal</span></p>
        </div>
        <p className="mt-1 text-xs text-muted">
          {ownN != null ? `Your number${est ? ` (worked out: ${est.kcal})` : ''}.` : 'Worked out from the workout, how long, and your weight.'}
          {weightAssumed && ' No weight logged yet, so it assumes 70 kg.'}
        </p>
        <div className="mt-2 flex items-end gap-2">
          <Field label="Use my own number" className="flex-1" hint="From a watch or the machine, if you have one.">
            <Input inputMode="numeric" value={own} onChange={e => setOwn(e.target.value)} placeholder={est ? String(est.kcal) : ''} />
          </Field>
          {own && <Button variant="ghost" onClick={() => setOwn('')}>Use worked out</Button>}
        </div>
      </div>

      <Button variant="primary" className="w-full" loading={busy} disabled={!minutesOk || !distOk || kcal == null} onClick={save}>
        {editing ? 'Save changes' : `Add ${kcal == null ? '' : `· ${Math.round(kcal)} kcal`}`}
      </Button>
    </div>
  )
}

function MakeOwn({ onBack, onMade }: { onBack: () => void; onMade: (c: CustomWorkout) => void }) {
  const [name, setName] = useState('')
  const [how, setHow] = useState<'level' | 'kcal'>('level')
  const [met, setMet] = useState(5)
  const [perHour, setPerHour] = useState('')
  const [minutes, setMinutes] = useState('30')
  const [emoji, setEmoji] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    if (!name.trim()) { toast.error('Give it a name'); return }
    const ph = num(perHour), m = num(minutes) ?? 30
    if (how === 'kcal' && (ph == null || !Number.isFinite(ph) || ph <= 0)) { toast.error('How many calories an hour?'); return }
    setBusy(true)
    try {
      const c = await addCustomWorkout({ name: name.trim(), minutes: m, emoji: emoji.trim() || undefined,
        ...(how === 'kcal' ? { kcal_per_hour: ph! } : { met }) })
      toast.success(`${c.name} is in your workouts`)
      onMade(c)
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      <Button variant="ghost" icon={ArrowLeft} onClick={onBack}>Back to the list</Button>
      <Field label="Name"><Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Tuesday boot camp" maxLength={200} autoFocus /></Field>
      <div>
        <p className="mb-1.5 text-ui font-medium text-ink">How to count calories</p>
        <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="How to count calories">
          {([['level', 'By how hard it is'], ['kcal', 'Calories per hour']] as const).map(([k, label]) => (
            <button key={k} type="button" role="radio" aria-checked={how === k} onClick={() => setHow(k)}
              className={cn('rounded-control border-2 px-2 py-2 text-ui font-medium',
                how === k ? 'border-action bg-action/[0.15] text-ink' : 'border-line text-muted hover:border-ink/30')}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {how === 'level' ? (
        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="How hard">
          {OWN_LEVELS.map(l => (
            <button key={l.label} type="button" role="radio" aria-checked={met === l.met} onClick={() => setMet(l.met)}
              className={cn('rounded-control border-2 px-2 py-2 text-ui font-medium',
                met === l.met ? 'border-action bg-action/[0.15] text-ink' : 'border-line text-muted hover:border-ink/30')}>
              {l.label}
            </button>
          ))}
        </div>
      ) : (
        <Field label="Calories burned in an hour" hint="From a fitness watch or the class description.">
          <Input inputMode="numeric" value={perHour} onChange={e => setPerHour(e.target.value)} placeholder="e.g. 400" />
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Usual minutes"><Input inputMode="numeric" value={minutes} onChange={e => setMinutes(e.target.value)} /></Field>
        <Field label="Emoji (optional)"><Input value={emoji} onChange={e => setEmoji(e.target.value)} placeholder="💪" maxLength={4} /></Field>
      </div>
      <Button variant="primary" className="w-full" loading={busy} onClick={save}>Save to my workouts</Button>
    </div>
  )
}
