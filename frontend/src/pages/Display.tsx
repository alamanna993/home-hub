import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { CalendarDays, Heart, PencilLine, ShoppingCart, Timer, X } from 'lucide-react'
import {
  completeChore, errorText, getChores, getDailyVerse, getDisplayConfig, getEvents, getFamily, getLeftovers, getMeals, getRecipe, getShopping,
  getUpcoming, getWeather, uncompleteChore, getRewards, askReward, cancelReward, tickChoreStep, getMemory, getCurrentNote, postNote,
  type RewardShop, type MemoryFamily, type FamilyNote, type CalendarEvent, type Chore, type DailyVerse, type DisplayConfig, type FamilyMember, type Meal, type Recipe,
  type LeftoverList, type ShoppingLine, type Upcoming, type Weather,
} from '../lib/api'
import { EmeraldChatProvider, useEmeraldChat } from '../hooks/useEmeraldChat'
import EmeraldPanel from '../components/EmeraldPanel'
import { EmeraldMark } from '../components/EmeraldMark'
import { cn } from '../lib/utils'
import { getUse24, localIso } from '../lib/time'
import {
  ChoresCard, ComingUpCard, DayView, FamilyView, LeftoversSheet, MemorySheet, leftoverUrgent, NoteCard, NoteSheet, PersonSheet, ShoppingCard, TodayCard, VerseCard, WeatherNow, byPerson, choresToday, ymd,
} from '../components/display/cards'
import { TimerBanner, TimerChips, TimerSheet, unlockSound, useTimers } from '../components/display/timers'
import Screensaver from '../components/display/Screensaver'
import { WallMotion, adventText, countdownText } from '../components/ThemeDecor'
import { useTheme } from '../hooks/useTheme'
import '../components/display/wall.css'

const NIGHT_FROM = 22   // dim from 10pm
const NIGHT_TO = 6      // until 6am

/** Keep the screen on: the Wake Lock API where the browser allows it (https), otherwise a looping
 *  video, the long-standing trick. Neither is certain on every tablet, so the page also says what to set. */
function useAwake() {
  const [method, setMethod] = useState<'lock' | 'video' | 'none'>('none')
  const video = useRef<HTMLVideoElement | null>(null)
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null
    let cancelled = false
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }

    async function acquire() {
      if (nav.wakeLock) {
        try { lock = await nav.wakeLock.request('screen'); if (!cancelled) setMethod('lock'); return } catch { /* fall through */ }
      }
      try {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 16
        const ctx = canvas.getContext('2d')!
        const tick = setInterval(() => { ctx.fillStyle = Math.random() > 0.5 ? '#000' : '#010101'; ctx.fillRect(0, 0, 16, 16) }, 1000)
        const v = document.createElement('video')
        v.muted = true; v.loop = true; v.playsInline = true
        v.setAttribute('playsinline', ''); v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0.01;pointer-events:none'
        v.srcObject = canvas.captureStream(1)
        document.body.appendChild(v)
        await v.play()
        video.current = v
        if (!cancelled) setMethod('video')
        v.addEventListener('emptied', () => clearInterval(tick))
      } catch { /* leave it to the tablet's own setting */ }
    }
    acquire()
    // A tab that was hidden loses its lock; take it again on return
    const onVisible = () => { if (document.visibilityState === 'visible') acquire() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
      lock?.release().catch(() => {})
      video.current?.remove()
    }
  }, [])
  return method
}

/** Landscape screens get the 1920x1080 wall scaled to fit (no scrolling); phones held upright get stacked cards. */
function useStage() {
  const read = () => {
    const w = window.innerWidth, h = window.innerHeight
    if (w < 900 || w < h * 1.15) return null
    const s = Math.min(w / 1920, h / 1080)
    return { s, x: (w - 1920 * s) / 2, y: (h - 1080 * s) / 2 }
  }
  const [stage, setStage] = useState(read)
  useEffect(() => {
    const on = () => setStage(read())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return stage
}

// The verse is kept on this device as well, so the wall still has it when the server is briefly unreachable
const verseKey = () => { try { return `hh_verse:${localStorage.getItem('hh_user') || ''}` } catch { return 'hh_verse:' } }
function savedVerse(): DailyVerse | null {
  try {
    const v = JSON.parse(localStorage.getItem(verseKey()) || 'null')
    return v?.day === new Date().toDateString() ? v.verse : null
  } catch { return null }
}

/** Full-screen family display for a tablet or a screen in the kitchen. */
export default function Display() {
  return (
    <EmeraldChatProvider>
      <DisplayScreen />
      <EmeraldPanel />
    </EmeraldChatProvider>
  )
}

type Sheet = null | { kind: 'note' } | { kind: 'memory' } | { kind: 'timer' } | { kind: 'person'; name: string } | { kind: 'day' } | { kind: 'family' } | { kind: 'leftovers' }

function DisplayScreen() {
  const { openPanel } = useEmeraldChat()
  const { wall: theme, refresh: refreshTheme } = useTheme()
  const awake = useAwake()
  const stage = useStage()
  const timers = useTimers()
  const [now, setNow] = useState(() => new Date())
  const [chores, setChores] = useState<Chore[]>([])
  const [shop, setShop] = useState<RewardShop | null>(null)
  const [memory, setMemory] = useState<MemoryFamily | null>(null)
  const [note, setNote] = useState<FamilyNote | null>(null)
  const [meals, setMeals] = useState<Meal[]>([])
  const [leftovers, setLeftovers] = useState<LeftoverList | null>(null)
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [family, setFamily] = useState<FamilyMember[]>([])
  const [shopping, setShopping] = useState<ShoppingLine[]>([])
  const [dinnerRecipe, setDinnerRecipe] = useState<Recipe | null>(null)
  const [weather, setWeather] = useState<Weather | null>(null)
  const [upcoming, setUpcoming] = useState<Upcoming[]>([])
  const [config, setConfig] = useState<DisplayConfig | null>(null)
  const [verse, setVerse] = useState<DailyVerse | null>(savedVerse)
  const [sheet, setSheet] = useState<Sheet>(null)
  const [saver, setSaver] = useState(false)
  const [wakeUntil, setWakeUntil] = useState(0)
  const lastTouch = useRef(Date.now())

  const load = useCallback(() => {
    const day = new Date()
    const start = new Date(day); start.setHours(0, 0, 0, 0)
    const end = new Date(start); end.setDate(end.getDate() + 1)
    refreshTheme()   // every minute, so a theme tried from the Themes page shows quickly
    getChores().then(setChores).catch(() => {})
    getRewards().then(setShop).catch(() => {})
    getMemory().then(setMemory).catch(() => {})
    getCurrentNote().then(setNote).catch(() => {})
    getEvents(localIso(start), localIso(end)).then(setEvents).catch(() => {})
    getFamily().then(setFamily).catch(() => {})
    getShopping().then(setShopping).catch(() => {})
    getLeftovers().then(setLeftovers).catch(() => {})
    getMeals(ymd(day), ymd(day)).then(m => {
      setMeals(m)
      const dinner = m.find(x => x.meal_type === 'dinner' && x.recipe_id)
      if (dinner?.recipe_id) getRecipe(dinner.recipe_id).then(setDinnerRecipe).catch(() => {})
      else setDinnerRecipe(null)
    }).catch(() => {})
  }, [refreshTheme])
  const loadSlow = useCallback(() => {
    getWeather().then(setWeather).catch(() => {})
    getUpcoming().then(setUpcoming).catch(() => {})
    getDisplayConfig().then(setConfig).catch(() => {})
    getDailyVerse().then(v => {
      setVerse(v)
      try { if (v.available) localStorage.setItem(verseKey(), JSON.stringify({ day: new Date().toDateString(), verse: v })) } catch { /* fine */ }
    }).catch(() => {})
  }, [])

  useEffect(() => {
    load(); loadSlow()
    const fast = setInterval(load, 60_000)
    const slow = setInterval(loadSlow, 5 * 60_000)
    const clock = setInterval(() => setNow(new Date()), 15_000)
    return () => { clearInterval(fast); clearInterval(slow); clearInterval(clock) }
  }, [load, loadSlow])

  const hour = now.getHours()
  const night = (hour >= NIGHT_FROM || hour < NIGHT_TO) && now.getTime() > wakeUntil
  const ringing = timers.ringing.length > 0

  // The screensaver: after the chosen idle minutes, never at night (dimming wins), never over a sheet or a ringing timer
  const idleMinutes = config?.idle_minutes ?? 5
  useEffect(() => {
    if (!idleMinutes) return
    const id = setInterval(() => {
      if (!sheet && !ringing && !document.hidden && Date.now() - lastTouch.current > idleMinutes * 60_000) setSaver(true)
    }, 10_000)
    return () => clearInterval(id)
  }, [idleMinutes, sheet, ringing])
  useEffect(() => { if (ringing || night) setSaver(false) }, [ringing, night])

  const todays = useMemo(() => choresToday(chores, now), [chores, now])
  const people = useMemo(() => byPerson(todays, family), [todays, family])
  const dinner = meals.find(m => m.meal_type === 'dinner')

  const coins = useMemo(() => Object.fromEntries((shop?.balances || []).map(b => [b.name, b.coins])), [shop])
  const refreshShop = () => getRewards().then(setShop).catch(() => {})

  async function tick(c: Chore) {
    setChores(cur => cur.map(x => (x.id === c.id ? { ...x, done_this_period: !c.done_this_period } : x)))
    try {
      const updated = c.done_this_period ? await uncompleteChore(c.id) : await completeChore(c.id, c.assigned_to || undefined)
      setChores(cur => cur.map(x => (x.id === c.id ? updated : x)))
      if (c.coins) refreshShop()
    } catch (e) { toast.error(errorText(e)); load() }
  }

  async function step(c: Chore, i: number, done: boolean) {
    const ticked = new Set(c.steps_done || []); if (done) ticked.add(i); else ticked.delete(i)
    setChores(cur => cur.map(x => (x.id === c.id ? { ...x, steps_done: [...ticked] } : x)))
    try {
      const updated = await tickChoreStep(c.id, i, done, c.assigned_to || undefined)
      setChores(cur => cur.map(x => (x.id === c.id ? updated : x)))
      if (updated.done_this_period !== c.done_this_period && c.coins) refreshShop()
    } catch (e) { toast.error(errorText(e)); load() }
  }

  async function ask(rewardId: number, memberId: number) {
    try { const q = await askReward(rewardId, memberId); toast.success(`Asked for ${q.title}. A grown-up will say yes or no`); refreshShop() }
    catch (e) { toast.error(errorText(e)); refreshShop() }
  }
  async function cancelAsk(requestId: number) {
    try { await cancelReward(requestId); refreshShop() } catch (e) { toast.error(errorText(e)); refreshShop() }
  }

  const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !getUse24() })
  const person = sheet?.kind === 'person' ? people.find(p => p.name === sheet.name) : undefined
  const close = () => setSheet(null)

  const body = (
    <>
      <header className="wall-head">
        {/* decorations step aside while kitchen timers need the room */}
        {theme?.greeting ? (
          <div className="wall-brand themed">{theme.greeting}
            {theme.family_name ? <small>from the {theme.family_name}</small> : adventText(theme.advent) && <small>{adventText(theme.advent)}</small>}
            {theme.countdown?.days ? <small>{countdownText(theme)}</small> : !theme.family_name && <small>HomeHub kitchen</small>}
          </div>
        ) : <div className="wall-brand">HomeHub<small>Kitchen</small></div>}
        <button type="button" className="wall-pillbtn" onClick={() => { unlockSound(); setSheet({ kind: 'timer' }) }}>
          <Timer className="h-[1.3em] w-[1.3em]" aria-hidden /> Timer
        </button>
        <button type="button" className="wall-pillbtn" onClick={() => setSheet({ kind: 'note' })}>
          <PencilLine className="h-[1.3em] w-[1.3em]" aria-hidden /> Note
        </button>
        <TimerChips t={timers} onOpen={() => setSheet({ kind: 'timer' })} />
        <WeatherNow w={weather} />
        <div className="wall-clock">
          <b>{time.replace(/\s?[AP]M$/i, '')}</b>
          <span>{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</span>
        </div>
        <Link to="/" aria-label="Leave the kitchen display" className="wall-iconbtn self-start opacity-70"><X aria-hidden className="h-[1em] w-[1em]" /></Link>
      </header>

      <div className="wall-grid">
        <div className="wall-col" style={{ gridTemplateRows: 'minmax(0, 1.3fr) minmax(0, 1fr)' }}>
          <TodayCard events={events} now={now} dinner={dinner} dinnerRecipe={dinnerRecipe} rows={stage ? 4 : 6}
            leftovers={leftovers?.leftovers} onLeftovers={() => setSheet({ kind: 'leftovers' })} />
          <VerseCard verse={verse} memory={memory} onMemory={() => setSheet({ kind: 'memory' })} />
        </div>
        <ChoresCard people={people} upcoming={upcoming} coins={coins} now={now} onOpen={name => setSheet({ kind: 'person', name })} />
        <div className="wall-col" style={{ gridTemplateRows: 'minmax(0, 1.25fr) minmax(0, 1fr)' }}>
          <ComingUpCard upcoming={upcoming} onOpen={() => setSheet({ kind: 'day' })} />
          {note ? <NoteCard note={note} onOpen={() => setSheet({ kind: 'note' })} /> : <ShoppingCard lines={shopping} />}
        </div>
      </div>

      <nav className="wall-doors" aria-label="More on the wall">
        <button type="button" className="wall-door" onClick={() => setSheet({ kind: 'day' })}>
          <CalendarDays aria-hidden /><span><b>The Day</b><small>week · countdowns</small></span>
        </button>
        <button type="button" className="wall-door" onClick={() => setSheet({ kind: 'family' })}>
          <Heart aria-hidden /><span><b>Family</b><small>chores · coins</small></span>
        </button>
        <button type="button" className="wall-door emerald" onClick={() => openPanel()}>
          <EmeraldMark size={0} className="!h-[1.9em] !w-[1.9em]" /><span><b>Ask Emerald</b><small>talk or type</small></span>
        </button>
        <Link to="/shopping" className="wall-door">
          <ShoppingCart aria-hidden /><span><b>Shopping</b><small>the family list</small></span>
        </Link>
      </nav>

      {awake === 'none' && !stage && (
        <p className="text-center text-sm text-muted">To keep this screen on, set the tablet to stay awake while charging (or Auto-Lock to Never).</p>
      )}

      {sheet?.kind === 'timer' && <TimerSheet t={timers} onClose={close} />}
      {sheet?.kind === 'note' && (
        <NoteSheet note={note} onClose={close} onSave={async strokes => { setNote(await postNote(strokes)) }} />
      )}
      {sheet?.kind === 'memory' && memory && (
        <MemorySheet memory={memory} onClose={close} onChanged={() => getMemory().then(setMemory).catch(() => {})} />
      )}
      {sheet?.kind === 'person' && person && (
        <PersonSheet person={person} now={now} onTick={tick} onStep={step} shop={shop}
          balance={shop?.balances.find(b => b.name === person.name)} onAsk={ask} onCancel={cancelAsk} onClose={close} />
      )}
      {sheet?.kind === 'day' && <DayView upcoming={upcoming} onClose={close} onChanged={() => getUpcoming().then(setUpcoming).catch(() => {})} />}
      {sheet?.kind === 'leftovers' && (
        <LeftoversSheet leftovers={leftovers?.leftovers ?? []} dinner={dinner} defaultDays={leftovers?.default_days ?? 4} onClose={close}
          onChanged={() => getLeftovers().then(setLeftovers).catch(() => {})} />
      )}
      {sheet?.kind === 'family' && <FamilyView people={people} onClose={close} onOpen={name => setSheet({ kind: 'person', name })} />}
      {saver && (
        <Screensaver now={now} weather={weather} events={events} dinner={dinner} dinnerRecipe={dinnerRecipe} upcoming={upcoming}
          leftoverNote={leftoverUrgent(leftovers?.leftovers ?? [])}
          people={people} verse={verse} theme={stage ? theme : null} onWake={() => { lastTouch.current = Date.now(); setSaver(false) }} />
      )}
      <TimerBanner t={timers} />
    </>
  )

  return (
    <div
      className={cn('wall h-app bg-canvas transition-[filter] duration-700', theme?.id && 'wall-themed', stage ? 'relative overflow-hidden' : 'overflow-y-auto', night && 'brightness-[0.4]')}
      onPointerDownCapture={() => { lastTouch.current = Date.now(); unlockSound(); if (night) setWakeUntil(Date.now() + 2 * 60 * 1000) }}
      onKeyDownCapture={() => { lastTouch.current = Date.now() }}
    >
      {stage && <WallMotion theme={theme} />}
      {stage ? (
        <div className="wall-stage" style={{ transform: `translate(${stage.x}px, ${stage.y}px) scale(${stage.s})` }}>{body}</div>
      ) : (
        <div className="wall-stacked">{body}</div>
      )}
    </div>
  )
}
