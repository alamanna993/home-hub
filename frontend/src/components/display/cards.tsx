import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import {
  Check, Cloud, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Moon, Refrigerator, RotateCcw, ShoppingCart, Snowflake, Sun, Trash2, UtensilsCrossed,
} from 'lucide-react'
import {
  createCountdown, deleteCountdown, errorText, getEvents, mediaUrl, saveLeftovers, updateLeftover, type Leftover,
  type CalendarEvent, type Chore, type CoinBalance, type DailyVerse, type FamilyMember, type FamilyNote, type NoteStroke, type Meal, type MemoryFamily, type Recipe, type RewardShop,
  type ShoppingLine, type Upcoming, type Weather,
} from '../../lib/api'
import { PARTS, PART_LABEL, coinWord, partNow } from '../../lib/chores'
import PersonAvatar from '../PersonAvatar'
import { formatTime, getUse24, localIso } from '../../lib/time'
import { WallSheet } from './WallSheet'
import MemoryStudy from '../MemoryStudy'
import NoteBoard, { NotePreview, noteAge } from '../NoteBoard'
import { dayWord, localDay } from '../LeftoverSheet'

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

/** 'Leftover chili needs eating today' when one is on its last day or past it (the screensaver, the wall line) */
export function leftoverUrgent(leftovers: Leftover[]) {
  const due = leftovers.filter(l => l.state === 'last_day' || l.state === 'past')
  if (!due.length) return null
  const names = due.map(l => l.title.toLowerCase())
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `Leftover ${list} ${due.length === 1 ? 'needs' : 'need'} eating today`
}

export function TodayCard({ events, now, dinner, dinnerRecipe, rows = 3, leftovers = [], onLeftovers }: {
  events: CalendarEvent[]; now: Date; dinner?: Meal; dinnerRecipe: Recipe | null; rows?: number
  leftovers?: Leftover[]; onLeftovers?: () => void
}) {
  const fridge = leftovers.filter(l => l.state !== 'frozen')
  const urgent = fridge.some(l => l.state === 'last_day' || l.state === 'past')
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
      {onLeftovers && (fridge.length > 0 || dinner) && (
        <button type="button" className={`wall-left${urgent ? ' urgent' : ''}`} onClick={onLeftovers}>
          <Refrigerator className="h-[1.2em] w-[1.2em] shrink-0" aria-hidden />
          {fridge.length ? <>
            <b>IN THE FRIDGE</b>
            <span className="name">{fridge.map(l => l.title.toLowerCase()
              + (l.state === 'last_day' ? ' (last day)' : l.state === 'past' ? ' (past its date)' : '')).join(', ')}</span>
          </> : <span className="name">Save leftovers</span>}
        </button>
      )}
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

export const Coin = ({ n }: { n: number }) => <span className="wall-coin"><i aria-hidden>¢</i>{n}</span>

export function ChoresCard({ people, upcoming, onOpen, coins, now }: {
  people: ReturnType<typeof byPerson>; upcoming: Upcoming[]; onOpen: (name: string) => void
  coins?: Record<string, number>; now?: Date
}) {
  const parted = people.some(p => p.chores.some(c => c.part && c.part !== 'anytime'))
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
      <h2 id="w-chores" className="wall-ctitle">Chores <span>{total ? `${done} of ${total} done` : ''}{parted && now ? ` · ${PART_LABEL[partNow(now)].toLowerCase()} now` : ''}</span></h2>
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
                {coins && coins[p.name] != null && <Coin n={coins[p.name]} />}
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

/** One person's chores, big enough for small fingers: grouped by part of the day, with steps, and their shop. */
export function PersonSheet({ person, now, onTick, onStep, shop, balance, onAsk, onCancel, onClose }: {
  person: ReturnType<typeof byPerson>[number]; now: Date; onTick: (c: Chore) => void; onStep: (c: Chore, i: number, done: boolean) => void
  shop?: RewardShop | null; balance?: CoinBalance; onAsk: (rewardId: number, memberId: number) => void; onCancel: (requestId: number) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<'list' | 'shop'>('list')
  const head = person.member
    ? <PersonAvatar name={person.name} icon={person.member.icon} photo={person.member.photo_url} size={0} className="!h-[3em] !w-[3em] !text-[1.6em]" />
    : null
  const sub = (c: Chore) => [
    person.name === ANYONE ? c.assigned_to || 'Anyone can do it' : '',
    c.coins && balance ? coinWord(c.coins) : '',
    c.habit && c.streak ? `🔥 ${c.streak} in a row` : '',
    c.rotation && c.rotation.length > 1 ? 'your turn' : '',
  ].filter(Boolean).join(' · ')
  const row = (c: Chore) => {
    const s = sub(c)
    return (
      <div key={c.id} style={{ display: 'grid', gap: '0.4em' }}>
        <button type="button" role="checkbox" aria-checked={c.done_this_period} onClick={() => onTick(c)}
          className={`wall-task${c.done_this_period ? ' done' : ''}`}>
          <span className="ic" aria-hidden>{c.icon || '🧹'}</span>
          <span className="tx"><span>{c.title}</span>{s && <small>{s}</small>}</span>
          <span className="box" aria-hidden>{c.done_this_period && <Check strokeWidth={3} className="h-[1.2em] w-[1.2em]" />}</span>
        </button>
        {!!c.steps?.length && !c.done_this_period && (
          <div className="wall-steps" role="group" aria-label={`${c.title} steps`}>
            {c.steps.map((st, i) => {
              const on = (c.steps_done || []).includes(i)
              return (
                <button key={i} type="button" className="wall-step" aria-pressed={on} onClick={() => onStep(c, i, !on)}>
                  {on ? '✓ ' : ''}{st}
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }
  const parted = person.chores.some(c => c.part && c.part !== 'anytime')
  const current = partNow(now)
  const earns = !!balance && !!person.member
  const mine = (shop?.waiting || []).filter(q => q.member_id === person.member?.id)
  const actions = earns ? <>
    <Coin n={balance!.coins} />
    <button type="button" className="wall-pillbtn" onClick={() => setTab(t => (t === 'list' ? 'shop' : 'list'))}>
      {tab === 'list' ? <><span aria-hidden>🛍️</span> Shop</> : <><Check aria-hidden className="h-[1.1em] w-[1.1em]" /> My list</>}
    </button>
  </> : undefined

  let body
  if (tab === 'shop' && earns) {
    const rewards = shop?.rewards || []
    body = (
      <div className="wall-scroll">
        {mine.length > 0 && <>
          <p className="wall-sub">Waiting for a grown-up</p>
          {mine.map(q => (
            <div key={q.id} className="wall-row" style={{ flexWrap: 'nowrap' }}>
              <span style={{ fontSize: '1.4em' }} aria-hidden>{q.icon || '🎁'}</span>
              <span style={{ flex: 1 }}>{q.title} <span style={{ color: 'rgb(var(--muted))' }}>({coinWord(q.cost)} held)</span></span>
              <button type="button" className="wall-pillbtn" onClick={() => onCancel(q.id)}>Never mind</button>
            </div>
          ))}
        </>}
        <p className="wall-sub">Spend your coins</p>
        {rewards.length === 0 ? <p className="wall-empty">The shop is empty. Ask a grown-up to add some rewards.</p> : (
          <div className="wall-shop-grid">
            {rewards.map(r => {
              const asked = mine.some(q => q.reward_id === r.id)
              const short = r.cost - balance!.coins
              return (
                <div key={r.id} className="wall-prize">
                  <span className="big" aria-hidden>{r.icon || '🎁'}</span>
                  <b>{r.title}</b>
                  <Coin n={r.cost} />
                  <button type="button" className={asked ? 'asked' : undefined} disabled={asked || short > 0}
                    onClick={() => onAsk(r.id, person.member!.id)}>
                    {asked ? 'Asked ✓' : short > 0 ? `Need ${short} more` : 'Ask for it'}
                  </button>
                </div>
              )
            })}
          </div>
        )}
        <p style={{ color: 'rgb(var(--muted))', fontSize: '0.8em' }}>A grown-up says yes on their phone. If they say no, the coins come back.</p>
      </div>
    )
  } else if (parted) {
    const order = PARTS.filter(p => person.chores.some(c => (c.part || 'anytime') === p))
    body = (
      <div className="wall-scroll">
        {person.chores.every(c => c.done_this_period) && <p className="wall-empty">All done today. Well done!</p>}
        {order.map(p => (
          <div key={p} style={{ display: 'grid', gap: '0.5em' }}>
            <p className={`wall-part${p === current ? ' now' : ''}`}>{PART_LABEL[p]}{p === current ? ' · now' : ''}</p>
            {person.chores.filter(c => (c.part || 'anytime') === p).map(row)}
          </div>
        ))}
      </div>
    )
  } else {
    const left = person.chores.filter(c => !c.done_this_period)
    const done = person.chores.filter(c => c.done_this_period)
    body = (
      <div className="wall-scroll">
        {left.length === 0 && <p className="wall-empty">All done today. Well done!</p>}
        {left.map(row)}
        {done.length > 0 && <><p className="wall-sub">Done</p>{done.map(row)}</>}
      </div>
    )
  }
  return (
    <WallSheet title={person.name === ANYONE ? 'Anyone can do these' : `${person.name}'s chores`} head={head} actions={actions} onClose={onClose}>
      {body}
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

function MemoryLine({ memory, onOpen }: { memory?: MemoryFamily | null; onOpen?: () => void }) {
  if (!memory?.available || !onOpen) return null
  const due = memory.people.reduce((n, p) => n + p.due, 0)
  const started = memory.people.some(p => p.verses.length)
  if (!memory.week && !started) return null
  const w = memory.week
  return (
    <button type="button" className="wall-memory" onClick={onOpen}>
      <span aria-hidden>📖</span>
      <span className="t">
        {w ? <>Memory verse: <b>{w.reference}</b>{w.learning ? ` · ${w.learned ?? 0} of ${w.learning} know it` : ''}</> : <>Memory verses</>}
      </span>
      {due > 0 && <span className="n">{due} to practise</span>}
    </button>
  )
}

export function VerseCard({ verse, memory, onMemory }: { verse: DailyVerse | null; memory?: MemoryFamily | null; onMemory?: () => void }) {
  if (!verse?.available || !verse.verses?.length) return (
    <section className="wall-card"><h2 className="wall-ctitle">Verse</h2><p className="wall-empty">No Bible on this server</p></section>
  )
  return (
    <section className="wall-card" aria-labelledby="w-verse">
      <h2 id="w-verse" className="wall-ctitle">Verse of the day <span>{verse.chosen || verse.version}</span></h2>
      <blockquote className="wall-verse" style={{ margin: 0 }}>{verse.verses.map(v => v.text).join(' ')}</blockquote>
      <p className="wall-verse-ref">{verse.reference}</p>
      <MemoryLine memory={memory} onOpen={onMemory} />
    </section>
  )
}

/** Memory verses on the wall: pick who's practising, then go through what's due today. */
export function MemorySheet({ memory, onChanged, onClose }: { memory: MemoryFamily; onChanged: () => void; onClose: () => void }) {
  const [who, setWho] = useState<number | null>(null)
  const [done, setDone] = useState<number[]>([])
  const [later, setLater] = useState<number[]>([])
  const p = memory.people.find(x => x.member_id === who)
  const queue = (p?.verses ?? []).filter(v => v.is_due && !done.includes(v.id))
    .sort((a, b) => later.indexOf(a.id) - later.indexOf(b.id))
  const head = p ? <PersonAvatar name={p.name} icon={p.icon ?? undefined} photo={p.photo_url} size={0} className="!h-[3em] !w-[3em] !text-[1.6em]" /> : null
  return (
    <WallSheet title={p ? `${p.name}'s verses` : 'Memory verses'} head={head} onClose={onClose}
      actions={p ? <button type="button" className="wall-pillbtn" onClick={() => { setWho(null); setDone([]); setLater([]) }}>Everyone</button> : undefined}>
      <div className="wall-scroll">
        {!p ? <>
          {memory.week && (
            <div style={{ display: 'grid', gap: '0.3em' }}>
              <p className="wall-sub">Verse of the week</p>
              <blockquote className="wall-verse" style={{ margin: 0 }}>{memory.week.text}</blockquote>
              <p className="wall-verse-ref" style={{ marginTop: 0 }}>{memory.week.reference}</p>
            </div>
          )}
          <p className="wall-sub">Who's practising?</p>
          <div className="wall-shop-grid">
            {memory.people.map(x => (
              <button key={x.member_id} type="button" className="wall-prize" style={{ cursor: 'pointer', font: 'inherit', color: 'inherit' }}
                onClick={() => setWho(x.member_id)}>
                <PersonAvatar name={x.name} icon={x.icon ?? undefined} photo={x.photo_url} size={0} className="!h-[2.6em] !w-[2.6em] !text-[1.4em]" />
                <b>{x.name}</b>
                <span style={{ color: 'rgb(var(--muted))', fontSize: '0.85em' }}>
                  {x.due ? `${x.due} to practise` : x.verses.length ? 'All caught up' : 'No verses yet'}
                </span>
              </button>
            ))}
          </div>
        </> : queue.length ? (
          <MemoryStudy verse={queue[0]} who={`${queue.length} to practise`} onRated={v => {
            if (v.is_due) setLater(l => [...l.filter(x => x !== v.id), v.id]); else setDone(d => [...d, v.id])
            onChanged()
          }} />
        ) : (
          <p className="wall-empty">{p.verses.length ? 'All done for today. Well done!' : 'No verses yet. Add some on the Verses page.'}</p>
        )}
      </div>
    </WallSheet>
  )
}

/** The family note, as a yellow slip on the wall. */
export function NoteCard({ note, onOpen }: { note: FamilyNote; onOpen: () => void }) {
  const from = [note.created_by && `from ${note.created_by}`, noteAge(note.created_at)].filter(Boolean).join(' · ')
  return (
    <button type="button" className="wall-card wall-slip" onClick={onOpen} aria-label={`The family note${from ? `, ${from}` : ''}. Open it`}>
      <h2 className="wall-ctitle">The note <span>{from}</span></h2>
      <NotePreview strokes={note.strokes} className="wall-slip-canvas" />
    </button>
  )
}

/** Read the note big, or draw a new one (or add to it) with a finger. */
export function NoteSheet({ note, onSave, onClose }: {
  note: FamilyNote | null; onSave: (strokes: NoteStroke[]) => Promise<void>; onClose: () => void
}) {
  const [mode, setMode] = useState<'view' | 'new' | 'add'>(note ? 'view' : 'new')
  const [saving, setSaving] = useState(false)
  async function save(strokes: NoteStroke[]) {
    setSaving(true)
    try { await onSave(strokes); onClose() } catch (e) { toast.error(errorText(e)) } finally { setSaving(false) }
  }
  const actions = note && mode === 'view' ? <>
    <button type="button" className="wall-pillbtn" onClick={() => setMode('add')}>Add to it</button>
    <button type="button" className="wall-pillbtn emerald" onClick={() => setMode('new')}>New note</button>
  </> : note ? <button type="button" className="wall-pillbtn" onClick={() => setMode('view')}>Back</button> : undefined
  return (
    <WallSheet title={mode === 'view' ? 'The family note' : mode === 'add' ? 'Add to the note' : 'New note'} wide actions={actions} onClose={onClose}>
      <div className="wall-scroll">
        {mode === 'view' && note ? <>
          <div className="wall-slip-big"><NotePreview strokes={note.strokes} className="aspect-video w-full" /></div>
          <p style={{ color: 'rgb(var(--muted))', fontSize: '0.85em' }}>{[note.created_by && `From ${note.created_by}`, noteAge(note.created_at)].filter(Boolean).join(' · ')}</p>
        </> : (
          <NoteBoard key={mode} initial={mode === 'add' && note ? note.strokes : []} onSave={save} saving={saving}
            canvasClassName="wall-note-board" />
        )}
      </div>
    </WallSheet>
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

// ------------------------------------------------------------------ leftovers
/** Leftovers on the wall: big Ate it / Tossed rows, and one tap to save tonight's dinner */
export function LeftoversSheet({ leftovers, dinner, defaultDays, onChanged, onClose }: {
  leftovers: Leftover[]; dinner?: Meal; defaultDays: number; onChanged: () => void; onClose: () => void
}) {
  const [busy, setBusy] = useState<number | 'save' | null>(null)
  // Finished here: kept on the sheet with an Undo until it closes (the reloaded list no longer has them)
  const [done, setDone] = useState<Record<number, { l: Leftover; status: 'eaten' | 'tossed' }>>({})
  const savedDinner = dinner && leftovers.some(l => l.meal_plan_id === dinner.id)
  const until = (l: Leftover) => dayWord(localDay(l.good_until))
  const say = (l: Leftover) => l.state === 'past' ? 'Past its date: time to toss it'
    : l.state === 'last_day' ? 'Last day today' : l.state === 'soon' ? 'Good through tomorrow'
    : l.frozen ? `In the freezer until ${until(l)}` : `Good until ${until(l)}`
  async function mark(l: Leftover, status: 'eaten' | 'tossed' | 'in') {
    setBusy(l.id)
    try {
      await updateLeftover(l.id, { status })
      setDone(d => { const n = { ...d }; if (status === 'in') delete n[l.id]; else n[l.id] = { l, status }; return n })
      onChanged()
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(null) }
  }
  async function saveDinner() {
    if (!dinner) return
    setBusy('save')
    try {
      const l = await saveLeftovers({ meal_plan_id: dinner.id, days: defaultDays })
      toast.success(`Leftovers saved, good until ${until(l)}`)
      onChanged()
    } catch (e) { toast.error(errorText(e)) } finally { setBusy(null) }
  }
  const shown = [...leftovers.filter(l => l.status === 'in' && !done[l.id]), ...Object.values(done).map(d => d.l)]
    .sort((a, b) => a.good_until.localeCompare(b.good_until) || a.id - b.id)
  return (
    <WallSheet title="Leftovers" onClose={onClose}
      actions={dinner && !savedDinner ? (
        <button type="button" className="wall-pillbtn" disabled={busy === 'save'} onClick={saveDinner}>
          <Refrigerator aria-hidden className="h-[1.1em] w-[1.1em]" />Save the {dinner.title.toLowerCase()}
        </button>
      ) : undefined}>
      <div className="wall-scroll">
        {shown.length === 0 ? (
          <p className="wall-empty">No leftovers in the fridge.{dinner && !savedDinner ? ` Any ${dinner.title.toLowerCase()} left after dinner? Save it above.` : ''}</p>
        ) : shown.map(l => done[l.id] ? (
          <div key={l.id} className="wall-task done">
            <span className="tx"><span>{l.title}</span><small>{done[l.id].status === 'eaten' ? 'Eaten' : 'Tossed'}</small></span>
            <button type="button" className="wall-pillbtn" disabled={busy === l.id} onClick={() => mark(l, 'in')}>
              <RotateCcw aria-hidden className="h-[1em] w-[1em]" />Undo
            </button>
          </div>
        ) : (
          <div key={l.id} className={`wall-task wall-leftover ${l.state}`}>
            {l.frozen ? <Snowflake className="ic h-[1.3em] w-[1.3em]" aria-hidden /> : <Refrigerator className="ic h-[1.3em] w-[1.3em]" aria-hidden />}
            <span className="tx">{l.title}<small>{say(l)}{l.servings ? `, about ${l.servings} serving${l.servings === 1 ? '' : 's'}` : ''}</small></span>
            <button type="button" className="wall-pillbtn emerald" disabled={busy === l.id} onClick={() => mark(l, 'eaten')}>
              <Check aria-hidden className="h-[1em] w-[1em]" />Ate it
            </button>
            <button type="button" className="wall-pillbtn" disabled={busy === l.id} onClick={() => mark(l, 'tossed')}>
              <Trash2 aria-hidden className="h-[1em] w-[1em]" />Tossed
            </button>
          </div>
        ))}
      </div>
    </WallSheet>
  )
}
