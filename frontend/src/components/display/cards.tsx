import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import {
  Check, Cloud, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Moon, ShoppingCart, Sun, Trash2, UtensilsCrossed,
} from 'lucide-react'
import {
  createCountdown, deleteCountdown, errorText, getEvents, mediaUrl,
  type CalendarEvent, type Chore, type DailyVerse, type FamilyMember, type Meal, type Recipe, type ShoppingLine, type Upcoming, type Weather,
} from '../../lib/api'
import PersonAvatar from '../PersonAvatar'
import { formatTime, getUse24, localIso } from '../../lib/time'
import { WallSheet } from './WallSheet'

export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const hhmm = (iso: string) => formatTime(iso.slice(11, 16), getUse24())
const ANYONE = 'Anyone'

/** Chores due today (the same rule the wall has always used). */
export function choresToday(chores: Chore[], now: Date) {
  const weekday = (now.getDay() + 6) % 7
  return chores.filter(c =>
    c.frequency === 'daily' ||
    (c.frequency === 'weekly' && (c.day_of_week == null || c.day_of_week === weekday)) ||
    (c.frequency === 'biweekly' && (c.day_of_week == null || c.day_of_week === weekday)) ||
    (c.frequency === 'monthly' && now.getDate() === 1) ||
    (c.frequency === 'once' && !c.done_this_period))
}

/** Each person's chores today, in family order, with "Anyone" last. */
export function byPerson(todays: Chore[], family: FamilyMember[]) {
  const out: { name: string; member?: FamilyMember; chores: Chore[] }[] = []
  for (const m of family) {
    const mine = todays.filter(c => c.assigned_to === m.name)
    if (mine.length) out.push({ name: m.name, member: m, chores: mine })
  }
  const known = new Set(family.map(m => m.name))
  const others = todays.filter(c => !c.assigned_to || !known.has(c.assigned_to))
  if (others.length) out.push({ name: ANYONE, chores: others })
  return out
}

// ------------------------------------------------------------------ weather
export function WeatherIcon({ icon, day = true, className }: { icon: string; day?: boolean; className?: string }) {
  const p = { className, 'aria-hidden': true as const, strokeWidth: 1.8 }
  if (icon === 'clear') return day ? <Sun {...p} color="rgb(var(--honey))" /> : <Moon {...p} />
  if (icon === 'partly') return day ? <CloudSun {...p} /> : <CloudMoon {...p} />
  if (icon === 'fog') return <CloudFog {...p} />
  if (icon === 'rain') return <CloudRain {...p} color="rgb(var(--action))" />
  if (icon === 'snow') return <CloudSnow {...p} color="rgb(var(--action))" />
  if (icon === 'storm') return <CloudLightning {...p} color="rgb(var(--warn))" />
  return <Cloud {...p} />
}

export const asOf = (iso: string) =>
  new Date(iso.endsWith('Z') ? iso : iso + 'Z').toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !getUse24() })

export function WeatherNow({ w }: { w: Weather | null }) {
  const r = w?.reading
  if (!r || r.current.temp == null) return null
  const deg = '°'
  return (
    <div className="wall-wx">
      <WeatherIcon icon={r.current.icon} day={r.current.is_day} className="h-[1.6em] w-[1.6em]" />
      <div>
        {r.current.temp}{deg}
        <small>
          {r.current.label}{r.today.high != null && ` · H ${r.today.high}${deg} L ${r.today.low}${deg}`}
          {w.stale && <span className="stale"> · as of {asOf(r.fetched_at)}</span>}
        </small>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ today
export function splitDay(events: CalendarEvent[], now: Date) {
  const t = now.getTime()
  const sorted = [...events].sort((a, b) => (a.all_day === b.all_day ? a.start.localeCompare(b.start) : a.all_day ? -1 : 1))
  const endOf = (e: CalendarEvent) => new Date(e.end || e.start).getTime() + (e.end ? 0 : 60 * 60 * 1000)
  const earlier = sorted.filter(e => !e.all_day && endOf(e) <= t)
  const ahead = sorted.filter(e => e.all_day || endOf(e) > t)
  const next = ahead.find(e => !e.all_day)
  return { earlier, ahead, next, nowOn: next && new Date(next.start).getTime() <= t }
}

export function TodayCard({ events, now, dinner, dinnerRecipe, rows = 3 }: {
  events: CalendarEvent[]; now: Date; dinner?: Meal; dinnerRecipe: Recipe | null; rows?: number
}) {
  const { earlier, ahead, next, nowOn } = splitDay(events, now)
  // the next event first, then the rest in order
  const order = next ? [next, ...ahead.filter(e => e !== next)] : ahead
  const shown = order.slice(0, rows)
  const hidden = order.length - shown.length
  const photo = mediaUrl(dinnerRecipe?.image_url)
  return (
    <section className="wall-card" aria-labelledby="w-today">
      <h2 id="w-today" className="wall-ctitle">Today <span>{events.length ? `${events.length} thing${events.length > 1 ? 's' : ''}` : ''}</span></h2>
      {shown.length === 0 ? (
        <p className="wall-empty">{earlier.length ? 'Nothing else today' : 'A free day'}</p>
      ) : shown.map(e => (
        <div key={e.id} className={`wall-ev${e === next ? ' next' : ''}`}>
          <time>{e.all_day ? 'All day' : hhmm(e.start)}</time>
          <span className="wall-dot" style={{ background: e.color || 'rgb(var(--action))' }} aria-hidden />
          <span className="t">{e === next && <span className="lbl">{nowOn ? 'ON NOW' : 'NEXT UP'}</span>}{e.title}</span>
        </div>
      ))}
      {(hidden > 0 || earlier.length > 0) && shown.length > 0 && (
        <p className="wall-more">{[hidden > 0 && `+${hidden} more`, earlier.length > 0 && `${earlier.length} earlier`].filter(Boolean).join(' · ')}</p>
      )}
      <Link className="wall-dinner" to={dinner?.recipe_id ? `/recipes/${dinner.recipe_id}` : '/meals'}>
        {photo ? <img src={photo} alt="" /> : <UtensilsCrossed className="h-[1.4em] w-[1.4em] shrink-0 text-honey" aria-hidden />}
        <b>DINNER</b>
        <span className="name">{dinner ? dinner.title : 'Not planned yet'}</span>
      </Link>
    </section>
  )
}

// ------------------------------------------------------------------ chores
function Ring({ done, total, color }: { done: number; total: number; color: string }) {
  const r = 46, c = 2 * Math.PI * r, f = total ? done / total : 0
  return (
    <svg viewBox="0 0 104 104" aria-hidden>
      <circle cx="52" cy="52" r={r} fill="none" stroke="rgb(var(--line))" strokeWidth="7" />
      <circle cx="52" cy="52" r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeDasharray={`${c * f} ${c}`} />
    </svg>
  )
}

export function ChoresCard({ people, upcoming, onOpen }: {
  people: ReturnType<typeof byPerson>; upcoming: Upcoming[]; onOpen: (name: string) => void
}) {
  const [i, setI] = useState(0)
  const ticker = upcoming.slice(0, 4)
  useEffect(() => {
    if (ticker.length < 2) return
    const id = setInterval(() => setI(n => n + 1), 8000)
    return () => clearInterval(id)
  }, [ticker.length])
  const cd = ticker.length ? ticker[i % ticker.length] : null
  const total = people.reduce((n, p) => n + p.chores.length, 0)
  const done = people.reduce((n, p) => n + p.chores.filter(c => c.done_this_period).length, 0)
  return (
    <section className="wall-card" aria-labelledby="w-chores">
      <h2 id="w-chores" className="wall-ctitle">Chores <span>{total ? `${done} of ${total} done` : ''}</span></h2>
      {people.length === 0 ? <p className="wall-empty">Nothing to do today</p> : (
        <div className={`wall-people${people.length > 4 ? ' many' : ''}`}>
          {people.map(p => {
            const d = p.chores.filter(c => c.done_this_period).length
            const all = d === p.chores.length
            return (
              <button key={p.name} type="button" className={`wall-person${all ? ' alldone' : ''}`} onClick={() => onOpen(p.name)}
                aria-label={`${p.name}: ${d} of ${p.chores.length} done. Open the list`}>
                <span className="wall-ring">
                  <Ring done={d} total={p.chores.length} color={all ? 'rgb(var(--emerald))' : p.member?.color || 'rgb(var(--action))'} />
                  <span>
                    {p.member
                      ? <PersonAvatar name={p.name} icon={p.member.icon} photo={p.member.photo_url} size={0} className="!h-full !w-full !text-[1.7em]" />
                      : <span className="flex h-full w-full items-center justify-center rounded-full bg-ink/[0.07] text-[1.6em]" aria-hidden>🧹</span>}
                  </span>
                </span>
                <span className="nm">{p.name}</span>
                <span className="cnt">{all ? 'All done!' : `${d} of ${p.chores.length}`}</span>
              </button>
            )
          })}
        </div>
      )}
      {cd && (
        <div className="wall-foot" aria-live="off">
          <span aria-hidden>{cd.icon}</span>
          <span className="ttl">{cd.title} ·</span>
          <b>{cd.days_left === 0 ? 'today' : cd.days_left === 1 ? 'tomorrow' : `${cd.days_left} days`}</b>
          {ticker.length > 1 && <span className="wall-dots" aria-hidden>{ticker.map((_, n) => <i key={n} className={n === i % ticker.length ? 'on' : ''} />)}</span>}
        </div>
      )}
    </section>
  )
}

/** One person's chores, big enough for small fingers. */
export function PersonSheet({ person, onTick, onClose }: {
  person: ReturnType<typeof byPerson>[number]; onTick: (c: Chore) => void; onClose: () => void
}) {
  const left = person.chores.filter(c => !c.done_this_period)
  const done = person.chores.filter(c => c.done_this_period)
  const head = person.member
    ? <PersonAvatar name={person.name} icon={person.member.icon} photo={person.member.photo_url} size={0} className="!h-[3em] !w-[3em] !text-[1.6em]" />
    : null
  const row = (c: Chore) => (
    <button key={c.id} type="button" role="checkbox" aria-checked={c.done_this_period} onClick={() => onTick(c)}
      className={`wall-task${c.done_this_period ? ' done' : ''}`}>
      <span className="ic" aria-hidden>{c.icon || '🧹'}</span>
      <span className="tx"><span>{c.title}</span>{person.name === ANYONE && <small>{c.assigned_to || 'Anyone can do it'}</small>}</span>
      <span className="box" aria-hidden>{c.done_this_period && <Check strokeWidth={3} className="h-[1.2em] w-[1.2em]" />}</span>
    </button>
  )
  return (
    <WallSheet title={person.name === ANYONE ? 'Anyone can do these' : `${person.name}'s chores`} head={head} onClose={onClose}>
      <div className="wall-scroll">
        {left.length === 0 && <p className="wall-empty">All done today. Well done!</p>}
        {left.map(row)}
        {done.length > 0 && <><p className="wall-sub">Done</p>{done.map(row)}</>}
      </div>
    </WallSheet>
  )
}

/** Everyone's chores side by side (the Family door). */
export function FamilyView({ people, onOpen, onClose }: {
  people: ReturnType<typeof byPerson>; onOpen: (name: string) => void; onClose: () => void
}) {
  return (
    <WallSheet title="Family chores today" wide onClose={onClose}>
      <div className="wall-scroll" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(12em, 1fr))', gap: '0.8em' }}>
        {people.length === 0 && <p className="wall-empty">No chores today</p>}
        {people.map(p => (
          <button key={p.name} type="button" className="wall-card" style={{ gap: '0.35em' }} onClick={() => onOpen(p.name)}>
            <span className="wall-row" style={{ flexWrap: 'nowrap' }}>
              {p.member && <PersonAvatar name={p.name} icon={p.member.icon} photo={p.member.photo_url} size={0} className="!h-[2em] !w-[2em] !text-[1.1em]" />}
              <b style={{ fontSize: '1.15em' }}>{p.name}</b>
              <span style={{ marginLeft: 'auto', color: 'rgb(var(--muted))' }}>{p.chores.filter(c => c.done_this_period).length}/{p.chores.length}</span>
            </span>
            {p.chores.map(c => (
              <span key={c.id} style={{ display: 'flex', gap: '0.4em', color: c.done_this_period ? 'rgb(var(--muted))' : undefined,
                textDecoration: c.done_this_period ? 'line-through' : undefined }}>
                <span aria-hidden>{c.done_this_period ? '✓' : c.icon || '•'}</span>{c.title}
              </span>
            ))}
          </button>
        ))}
      </div>
    </WallSheet>
  )
}

// ------------------------------------------------------------------ coming up, shopping, verse
const dayWords = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : null)
const niceDay = (iso: string) => new Date(iso + 'T12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })

export function ComingUpCard({ upcoming, onOpen }: { upcoming: Upcoming[]; onOpen: () => void }) {
  const list = upcoming.slice(0, 4)
  return (
    <button type="button" className="wall-card" onClick={onOpen} aria-labelledby="w-cd">
      <h2 id="w-cd" className="wall-ctitle">Coming up <span>{upcoming.length > 4 ? `+${upcoming.length - 4} more` : ''}</span></h2>
      {list.length === 0 ? <p className="wall-empty">Tap to add a countdown</p> : list.map(u => (
        <div key={`${u.kind}-${u.id ?? u.title}-${u.day}`} className="wall-cd">
          <b>{dayWords(u.days_left) ? <span aria-hidden>{u.icon}</span> : u.days_left}</b>
          <span className="ttl">{u.title}<small>{dayWords(u.days_left) ?? `days · ${niceDay(u.day)}`}</small></span>
        </div>
      ))}
    </button>
  )
}

export function ShoppingCard({ lines }: { lines: ShoppingLine[] }) {
  const open = lines.filter(l => !l.checked)
  return (
    <Link to="/shopping" className="wall-card" aria-label={`Shopping list: ${open.length} to get`} style={{ textDecoration: 'none' }}>
      <h2 className="wall-ctitle">Shopping list <span /></h2>
      <div className="wall-shop"><ShoppingCart className="h-[1.5em] w-[1.5em] text-action" aria-hidden /> To get <b>{open.length}</b></div>
      {open.length > 0 && <p className="wall-more" style={{ fontStyle: 'normal', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
        {open.slice(0, 8).map(l => l.name).join(', ')}{open.length > 8 ? '…' : ''}
      </p>}
    </Link>
  )
}

export function VerseCard({ verse }: { verse: DailyVerse | null }) {
  if (!verse?.available || !verse.verses?.length) return (
    <section className="wall-card"><h2 className="wall-ctitle">Verse</h2><p className="wall-empty">No Bible on this server</p></section>
  )
  return (
    <section className="wall-card" aria-labelledby="w-verse">
      <h2 id="w-verse" className="wall-ctitle">Verse of the day <span>{verse.chosen || verse.version}</span></h2>
      <blockquote className="wall-verse" style={{ margin: 0 }}>{verse.verses.map(v => v.text).join(' ')}</blockquote>
      <p className="wall-verse-ref">{verse.reference}</p>
    </section>
  )
}

/** The Day door: this week's calendar and every countdown, with a way to add one. */
export function DayView({ upcoming, onChanged, onClose }: { upcoming: Upcoming[]; onChanged: () => void; onClose: () => void }) {
  const [events, setEvents] = useState<CalendarEvent[] | null>(null)
  const [title, setTitle] = useState('')
  const [day, setDay] = useState('')
  useEffect(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0)
    const end = new Date(start); end.setDate(end.getDate() + 7)
    getEvents(localIso(start), localIso(end)).then(setEvents).catch(() => setEvents([]))
  }, [])
  const days = useMemo(() => {
    const out: { key: string; label: string; items: CalendarEvent[] }[] = []
    const d = new Date(); d.setHours(12, 0, 0, 0)
    for (let n = 0; n < 7; n++) {
      const key = ymd(d)
      out.push({ key, label: n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }),
        items: (events ?? []).filter(e => e.start.slice(0, 10) === key).sort((a, b) => (a.all_day === b.all_day ? a.start.localeCompare(b.start) : a.all_day ? -1 : 1)) })
      d.setDate(d.getDate() + 1)
    }
    return out
  }, [events])

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!title.trim() || !day) return
    try { await createCountdown({ title: title.trim(), day }); setTitle(''); setDay(''); toast.success('Countdown added'); onChanged() }
    catch (err) { toast.error(errorText(err)) }
  }
  return (
    <WallSheet title="The week ahead" wide onClose={onClose}>
      <div className="wall-scroll" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(16em, 1fr))', gap: '1.2em' }}>
        <div className="wall-day">
          {events === null ? <p className="wall-empty">Loading…</p> : days.map(d => (
            <div key={d.key}>
              <h3>{d.label}</h3>
              {d.items.length === 0 ? <p style={{ color: 'rgb(var(--muted))' }}>Nothing planned</p> : d.items.map(e => (
                <p key={e.id}><time>{e.all_day ? 'All day' : hhmm(e.start)}</time><span>{e.title}</span></p>
              ))}
            </div>
          ))}
        </div>
        <div className="wall-day">
          <h3>Countdowns</h3>
          {upcoming.length === 0 && <p style={{ color: 'rgb(var(--muted))' }}>None yet</p>}
          {upcoming.map(u => (
            <p key={`${u.kind}-${u.id ?? u.title}-${u.day}`} style={{ alignItems: 'center' }}>
              <time>{dayWords(u.days_left) ?? `${u.days_left} days`}</time>
              <span style={{ flex: 1 }}>{u.icon} {u.title}</span>
              {u.kind === 'countdown' && u.id != null && (
                <button type="button" className="wall-iconbtn" aria-label={`Remove ${u.title}`}
                  onClick={async () => { try { await deleteCountdown(u.id!); onChanged() } catch (err) { toast.error(errorText(err)) } }}>
                  <Trash2 aria-hidden className="h-[1em] w-[1em]" />
                </button>
              )}
            </p>
          ))}
          <form onSubmit={add} className="wall-row" style={{ marginTop: '0.6em' }}>
            <input className="wall-input" style={{ flex: '1 1 9em' }} placeholder="Road trip, Grandma visits…" aria-label="Countdown name"
              value={title} onChange={e => setTitle(e.target.value)} maxLength={120} />
            <input className="wall-input" type="date" aria-label="Day" value={day} min={ymd(new Date())} onChange={e => setDay(e.target.value)} />
            <button type="submit" className="wall-pillbtn" disabled={!title.trim() || !day}>Add</button>
          </form>
          <p style={{ color: 'rgb(var(--muted))', fontSize: '0.8em' }}>Birthdays come from each person (Chores page). Holidays are added for you.</p>
        </div>
      </div>
    </WallSheet>
  )
}
