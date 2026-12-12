import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import {
  CalendarPlus, Check, ChevronRight, Droplet, Dumbbell, Eye, EyeOff, Hourglass, Plus, Scale, ShoppingCart, UtensilsCrossed, Users,
} from 'lucide-react'
import {
  completeChore, errorText, getCurrentNote, getMeToday, getMeals, getPeopleToPick, getShopping, linkMe, uncompleteChore,
  type Chore, type FamilyNote, type Meal, type MeToday, type MyEvent, type PersonToPick,
} from '../lib/api'
import {
  addWater, addWeight, parseWeight, showWater, showWeight, startFast, stopFast, todayYmd, weightUnit, type Meal as DiaryMeal,
} from '../lib/diary'
import { Button, ConfirmDialog, Dialog, Field, Input, Page, Skeleton } from '../components/ui'
import { CalorieRing } from '../components/diary/charts'
import FoodSheet from '../components/diary/FoodSheet'
import WorkoutSheet from '../components/diary/WorkoutSheet'
import { REVEAL_SECONDS, hideWeight, revealWeight, useWeightShown } from '../components/diary/HiddenWeight'
import DailyVerse from '../components/DailyVerse'
import MedsToday from '../components/MedsToday'
import { DinnerLeftovers, LeftoversCard } from '../components/LeftoverSheet'
import { NotePreview, PAPER, noteAge } from '../components/NoteBoard'
import PersonAvatar from '../components/PersonAvatar'
import { ThemeBanner } from '../components/ThemeDecor'
import { useTheme } from '../hooks/useTheme'
import { useAuth } from '../hooks/useAuth'
import { formatTime, getUse24 } from '../lib/time'
import { cn } from '../lib/utils'

const greeting = (h: number) => (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening')
const mealNow = (h: number): DiaryMeal => (h < 10 ? 'breakfast' : h < 15 ? 'lunch' : h < 21 ? 'dinner' : 'snack')
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Each person's own space: their food and workouts today, their calendars, their chores. */
export default function Me() {
  const { member, refreshMe, username } = useAuth()
  const { mine: theme } = useTheme()
  const [data, setData] = useState<MeToday | null>(null)
  const [error, setError] = useState('')
  const [dinner, setDinner] = useState<Meal | null>(null)
  const [shopping, setShopping] = useState<number | null>(null)
  const [note, setNote] = useState<FamilyNote | null>(null)
  const [food, setFood] = useState(false)
  const [workout, setWorkout] = useState(false)
  const [weighing, setWeighing] = useState(false)
  const [stopping, setStopping] = useState(false)

  const load = useCallback(() => {
    getMeToday().then(d => { setData(d); setError('') }).catch(e => setError(errorText(e, "Your day couldn't load")))
    const t = todayYmd()
    getMeals(t, t).then(m => setDinner(m.find(x => x.meal_type === 'dinner') ?? null)).catch(() => {})
    getShopping().then(s => setShopping(s.filter(l => !l.checked).length)).catch(() => {})
    getCurrentNote().then(setNote).catch(() => {})
  }, [])
  useEffect(() => { load() }, [load])

  const now = new Date()
  const d = data?.diary
  const units = d?.units ?? 'us'
  const name = data?.member?.name ?? member?.name ?? username ?? ''

  async function water() {
    const ml = units === 'us' ? 237 : 250   // one 8 oz glass (the diary takes whole ml)
    try { await addWater(ml); toast.success(`+${showWater(ml, units)} of water`); load() } catch (e) { toast.error(errorText(e)) }
  }
  async function fast() {
    if (d?.fast) { setStopping(true); return }
    try { await startFast({ plan: d?.fast_plan }); toast.success('Fast started'); load() } catch (e) { toast.error(errorText(e)) }
  }

  return (
    <Page className="space-y-5">
      <ThemeBanner theme={theme}>
        <header className="flex items-center gap-3">
          {data?.member && <PersonAvatar name={data.member.name} icon={data.member.icon} photo={data.member.photo_url} size={52} />}
          <div className="min-w-0">
            <p className="text-sm font-medium text-honey">{now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
            <h1 className="truncate text-2xl font-semibold text-ink">{greeting(now.getHours())}{name ? `, ${name}` : ''}</h1>
          </div>
        </header>
      </ThemeBanner>

      {/* Today's scripture first, in her own version (kept on the phone too, so it shows even offline) */}
      <DailyVerse />

      {error && <p role="alert" className="rounded-panel border border-danger/30 bg-danger/[0.06] px-4 py-3 text-base text-danger">{error}</p>}

      {data && !data.member && <WhoAmI onDone={() => { refreshMe(); load() }} />}

      {/* Food and workouts today */}
      {!data ? <Skeleton className="h-56 w-full rounded-panel" /> : !d ? (
        <Link to="/diary" className="flex items-center gap-4 rounded-panel border border-line bg-surface p-5">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-action/10 text-action"><UtensilsCrossed size={26} aria-hidden /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-lg font-semibold text-ink">Set up your food diary</span>
            <span className="block text-base text-muted">A few questions, then calories and workouts show here.</span>
          </span>
          <ChevronRight size={22} aria-hidden className="text-muted" />
        </Link>
      ) : (
        <section aria-label="Today's food and workouts" className="rounded-panel border border-line bg-surface p-4">
          <div className="flex items-center gap-4">
            <CalorieRing eaten={d.net} target={d.goal} size={132} />
            <dl className="grid flex-1 grid-cols-1 gap-1.5 text-base">
              <Stat label="Eaten" value={d.eaten} />
              <Stat label="Burned" value={d.burned} tone="text-emerald" prefix={d.burned ? '−' : ''} />
              <Stat label="Net" value={d.net} strong />
              {d.goal != null && <Stat label="Goal" value={d.goal} muted />}
            </dl>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <Button variant="primary" size="md" icon={Plus} onClick={() => setFood(true)} className="h-14 text-base">Log food</Button>
            <Button size="md" icon={Dumbbell} onClick={() => setWorkout(true)} className="h-14 text-base">Log workout</Button>
          </div>
          <Link to="/diary" className="mt-3 flex min-h-11 items-center justify-center gap-1 text-base font-medium text-action">
            Open my diary <ChevronRight size={18} aria-hidden />
          </Link>
        </section>
      )}

      {/* Water, weight, fasting */}
      {d && (
        <div className="grid grid-cols-3 gap-3">
          <Tile icon={Droplet} label="Water" value={showWater(d.water_ml, units)} sub={`of ${showWater(d.water_goal_ml, units)}`}
            action="+1 glass" onClick={water} tone="text-action" />
          <Tile icon={Scale} label="Weight" value={d.weight ? `${showWeight(d.weight.kg, units)} ${weightUnit(units)}` : '—'} hidden={!!d.weight}
            sub={d.weight ? (d.weight.day === todayYmd() ? 'today' : `on ${new Date(d.weight.day + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`) : 'not yet'}
            action="Log" onClick={() => setWeighing(true)} tone="text-honey" />
          <Tile icon={Hourglass} label="Fasting" value={d.fast ? `${Math.floor(d.fast.hours)}h ${Math.round((d.fast.hours % 1) * 60)}m` : 'Not fasting'}
            sub={d.fast ? `of ${d.fast.target_hours ?? ''}h` : d.fast_plan} action={d.fast ? 'Stop' : 'Start'} onClick={fast}
            tone={d.fast ? 'text-emerald' : 'text-muted'} />
        </div>
      )}

      {/* Vitamins and medicine: what's due today (private) */}
      {data && <MedsToday />}

      <LeftoversCard />

      {/* My week */}
      {data && <MyWeek events={data.events ?? []} calendars={data.calendars ?? 0} />}

      {/* My chores */}
      {data?.member && <MyChores chores={data.chores ?? []} who={data.member.name} onChanged={load} />}

      {/* Memory verses to practise today */}
      {!!data?.verses_due && (
        <Link to="/verses" className="flex min-h-16 items-center gap-3 rounded-panel border border-line bg-surface px-4 py-3">
          <span className="text-2xl" aria-hidden>📖</span>
          <span className="min-w-0 flex-1 text-lg font-semibold text-ink">
            {data.verses_due === 1 ? 'A memory verse to practise' : `${data.verses_due} memory verses to practise`}
            <span className="block text-sm font-normal text-muted">A minute or two keeps them fresh</span>
          </span>
          <ChevronRight size={20} aria-hidden className="text-muted" />
        </Link>
      )}

      {/* Reward requests from the kitchen wall */}
      {!!data?.rewards_waiting && (
        <Link to="/chores" className="flex min-h-16 items-center gap-3 rounded-panel border border-honey/40 bg-honey/10 px-4 py-3">
          <span className="text-2xl" aria-hidden>🎁</span>
          <span className="min-w-0 flex-1 text-lg font-semibold text-ink">
            {data.rewards_waiting === 1 ? 'A reward request is waiting' : `${data.rewards_waiting} reward requests are waiting`}
            <span className="block text-sm font-normal text-muted">Say yes or not now on the Chores page</span>
          </span>
          <ChevronRight size={20} aria-hidden className="text-muted" />
        </Link>
      )}

      {/* The family note on the kitchen wall, while it's fresh (3 days) */}
      {note && note.created_at && Date.now() - new Date(note.created_at + (note.created_at.endsWith('Z') ? '' : 'Z')).getTime() < 3 * 86_400_000 && (
        <Link to="/notes" aria-label="The family note. Open notes" className="block rotate-[-0.6deg] overflow-hidden rounded-panel border border-[#EADFA4] p-3" style={{ background: PAPER }}>
          <span className="flex items-baseline justify-between text-sm font-semibold uppercase tracking-wide text-[#7a6a2a]">
            The note <span className="text-sm font-medium normal-case tracking-normal">{[note.created_by && `from ${note.created_by}`, noteAge(note.created_at)].filter(Boolean).join(' · ')}</span>
          </span>
          <NotePreview strokes={note.strokes} className="mt-1 aspect-video w-full" />
        </Link>
      )}

      {/* The family, one tap away */}
      <section aria-label="Family" className="overflow-hidden rounded-panel border border-line bg-surface">
        <Link to={dinner?.recipe_id ? `/recipes/${dinner.recipe_id}` : '/meals'} className="flex min-h-16 items-center gap-3 px-4 py-3">
          <UtensilsCrossed size={22} aria-hidden className="shrink-0 text-honey" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium uppercase tracking-wide text-muted">Dinner tonight</span>
            <span className="block truncate text-lg font-semibold text-ink">{dinner ? dinner.title : 'Not planned yet'}</span>
          </span>
          <ChevronRight size={20} aria-hidden className="text-muted" />
        </Link>
        <DinnerLeftovers dinner={dinner} className="border-t border-line" />
        <Link to="/shopping" className="flex min-h-14 items-center gap-3 border-t border-line px-4">
          <ShoppingCart size={22} aria-hidden className="shrink-0 text-action" />
          <span className="flex-1 text-base font-medium text-ink">Shopping list</span>
          {shopping != null && <span className="tnum text-lg font-semibold text-ink">{shopping}</span>}
          <ChevronRight size={20} aria-hidden className="text-muted" />
        </Link>
        <Link to="/family" className="flex min-h-14 items-center gap-3 border-t border-line px-4">
          <Users size={22} aria-hidden className="shrink-0 text-emerald" />
          <span className="flex-1 text-base font-medium text-ink">Family today</span>
          <ChevronRight size={20} aria-hidden className="text-muted" />
        </Link>
      </section>

      {d && <>
        <FoodSheet open={food} onClose={() => setFood(false)} day={todayYmd()} meal={mealNow(now.getHours())} editing={null}
          onSaved={() => { load() }} />
        <WorkoutSheet open={workout} onClose={() => setWorkout(false)} day={todayYmd()} units={units} editing={null}
          onSaved={() => { load() }} />
        <WeighIn open={weighing} units={units} onClose={() => setWeighing(false)} onSaved={load} />
        <ConfirmDialog open={stopping} onClose={() => setStopping(false)} confirmLabel="Stop fast"
          title="Stop your fast?" description={d.fast ? `You're ${Math.floor(d.fast.hours)} hours in.` : undefined}
          onConfirm={async () => { try { await stopFast(); toast.success('Fast ended'); load() } catch (e) { toast.error(errorText(e)) } }} />
      </>}
    </Page>
  )
}

function Stat({ label, value, prefix = '', tone, strong, muted }: {
  label: string; value: number; prefix?: string; tone?: string; strong?: boolean; muted?: boolean
}) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className={cn('text-muted', strong && 'font-medium text-ink')}>{label}</dt>
      <dd className={cn('tnum font-semibold', tone || 'text-ink', strong && 'text-lg', muted && 'font-medium text-muted')}>
        {prefix}{Math.round(value).toLocaleString()}
      </dd>
    </div>
  )
}

function Tile({ icon: Icon, label, value, sub, action, onClick, tone, hidden }: {
  icon: typeof Droplet; label: string; value: string; sub: string; action: string; onClick: () => void; tone: string
  /** A private number (weight): shown as dots until someone taps the eye. */
  hidden?: boolean
}) {
  const { shown } = useWeightShown()
  const masked = hidden && !shown
  return (
    <div className="relative">
      <button type="button" onClick={onClick} aria-label={`${label}: ${masked ? 'hidden' : value}, ${sub}. ${action}`}
        className="flex h-full min-h-[8.5rem] w-full flex-col items-start rounded-panel border border-line bg-surface p-3 text-left active:bg-ink/[0.04]">
        <span className={cn('flex items-center gap-1.5 text-sm font-medium', tone)}><Icon size={18} aria-hidden />{label}</span>
        <span className={cn('mt-1.5 text-lg font-semibold leading-tight text-ink tnum', masked && 'tracking-widest')}>
          {masked ? `••• ${value.split(' ').pop()}` : value}
        </span>
        <span className="text-sm text-muted">{sub}</span>
        <span className="mt-auto pt-2 text-base font-semibold text-action">{action}</span>
      </button>
      {hidden && (
        <button type="button" onClick={shown ? hideWeight : revealWeight}
          aria-label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()} for ${REVEAL_SECONDS} seconds`}
          className="absolute bottom-1 right-1 flex h-11 w-11 items-center justify-center rounded-control text-muted hover:text-ink active:bg-ink/[0.06]">
          {shown ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
        </button>
      )}
    </div>
  )
}

function WeighIn({ open, units, onClose, onSaved }: { open: boolean; units: 'us' | 'metric'; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState('')
  const kg = parseWeight(text, units)
  async function save() {
    if (!kg) return
    try { await addWeight(kg); toast.success('Weight logged'); setText(''); onClose(); onSaved() } catch (e) { toast.error(errorText(e)) }
  }
  return (
    <Dialog open={open} onClose={onClose} size="sm" title="Today's weight"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!kg} onClick={save}>Save</Button></>}>
      <form onSubmit={e => { e.preventDefault(); save() }}>
        <Field label={`Weight (${weightUnit(units)})`}>
          <Input autoFocus inputMode="decimal" value={text} onChange={e => setText(e.target.value)} data-autofocus />
        </Field>
      </form>
    </Dialog>
  )
}

function WhoAmI({ onDone }: { onDone: () => void }) {
  const [people, setPeople] = useState<PersonToPick[] | null>(null)
  useEffect(() => { getPeopleToPick().then(setPeople).catch(() => setPeople([])) }, [])
  const free = (people ?? []).filter(p => p.free)
  if (!people || free.length === 0) return null
  async function pick(p: PersonToPick) {
    try { await linkMe(p.id); toast.success(`Hi, ${p.name}!`); onDone() } catch (e) { toast.error(errorText(e)) }
  }
  return (
    <section aria-label="Which one are you?" className="rounded-panel border border-action/30 bg-action/[0.06] p-4">
      <p className="text-lg font-semibold text-ink">Which one are you?</p>
      <p className="text-base text-muted">So your chores and the family events you're in show here.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {free.map(p => (
          <button key={p.id} type="button" onClick={() => pick(p)}
            className="flex h-12 items-center gap-2 rounded-full border border-line bg-surface pl-1.5 pr-4 text-base font-medium text-ink active:bg-ink/[0.05]">
            <PersonAvatar name={p.name} icon={p.icon} photo={p.photo_url} size={36} />{p.name}
          </button>
        ))}
      </div>
    </section>
  )
}

function MyWeek({ events, calendars }: { events: MyEvent[]; calendars: number }) {
  const days = useMemo(() => {
    const out: { key: string; label: string; items: MyEvent[] }[] = []
    const d = new Date(); d.setHours(12, 0, 0, 0)
    for (let n = 0; n < 7; n++) {
      const key = dayKey(d)
      const items = events.filter(e => e.start.slice(0, 10) === key || (e.all_day && e.end && e.start.slice(0, 10) < key && e.end.slice(0, 10) >= key))
      if (n < 2 || items.length) {
        out.push({ key, items, label: n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }) })
      }
      d.setDate(d.getDate() + 1)
    }
    return out
  }, [events])
  return (
    <section aria-labelledby="my-week" className="rounded-panel border border-line bg-surface">
      <div className="flex items-center justify-between gap-2 px-4 pt-3">
        <h2 id="my-week" className="text-lg font-semibold text-ink">My week</h2>
        <Link to="/calendar" className="flex min-h-11 items-center gap-1 text-base font-medium text-action"><CalendarPlus size={18} aria-hidden /> Calendar</Link>
      </div>
      <div className="px-4 pb-3">
        {days.map(day => (
          <div key={day.key} className="pt-2">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-honey">{day.label}</h3>
            {day.items.length === 0 ? <p className="py-1.5 text-base text-muted">Nothing planned</p> : (
              <ul>
                {day.items.map((e, i) => (
                  <li key={`${e.id}-${i}`} className="flex min-h-12 items-center gap-3 border-b border-line py-1.5 last:border-0">
                    <span className="h-9 w-1 shrink-0 rounded-full" style={{ background: e.color || 'rgb(var(--action))' }} aria-hidden />
                    <span className="w-20 shrink-0 text-base text-muted tnum">{e.all_day ? 'All day' : formatTime(e.start.slice(11, 16), getUse24())}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-medium text-ink">{e.title}</span>
                      <span className="block truncate text-sm text-muted">{e.source === 'mine' ? e.calendar || 'My calendar' : 'Family'}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {calendars === 0 && (
          <Link to="/account#calendars" className="mt-3 flex min-h-12 items-center gap-2 rounded-control border border-dashed border-line px-3 text-base font-medium text-action">
            <Plus size={18} aria-hidden /> Add your Google, iPhone or Outlook calendar
          </Link>
        )}
      </div>
    </section>
  )
}

function MyChores({ chores, who, onChanged }: { chores: Chore[]; who: string; onChanged: () => void }) {
  const [list, setList] = useState(chores)
  useEffect(() => setList(chores), [chores])
  if (list.length === 0) return null
  async function tick(c: Chore) {
    setList(cur => cur.map(x => (x.id === c.id ? { ...x, done_this_period: !c.done_this_period } : x)))
    try { c.done_this_period ? await uncompleteChore(c.id) : await completeChore(c.id, who); onChanged() }
    catch (e) { toast.error(errorText(e)); onChanged() }
  }
  const done = list.filter(c => c.done_this_period).length
  return (
    <section aria-labelledby="my-chores" className="rounded-panel border border-line bg-surface p-4">
      <h2 id="my-chores" className="mb-2 flex items-baseline justify-between text-lg font-semibold text-ink">
        My chores <span className="text-base font-medium text-muted">{done} of {list.length}</span>
      </h2>
      <ul className="space-y-2">
        {list.map(c => (
          <li key={c.id}>
            <button type="button" role="checkbox" aria-checked={c.done_this_period} onClick={() => tick(c)}
              className={cn('flex min-h-14 w-full items-center gap-3 rounded-panel border px-3 text-left',
                c.done_this_period ? 'border-emerald/40 bg-emerald/[0.08]' : 'border-line bg-canvas active:bg-ink/[0.05]')}>
              <span className="w-8 text-center text-2xl" aria-hidden>{c.icon || '🧹'}</span>
              <span className={cn('flex-1 text-base font-medium', c.done_this_period ? 'text-muted line-through' : 'text-ink')}>{c.title}</span>
              <span className={cn('flex h-8 w-8 items-center justify-center rounded-full border-2',
                c.done_this_period ? 'border-emerald bg-emerald text-emerald-on' : 'border-muted/60')}>
                {c.done_this_period && <Check size={18} strokeWidth={3} aria-hidden />}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
