import { UtensilsCrossed } from 'lucide-react'
import { mediaUrl, type CalendarEvent, type DailyVerse, type Meal, type Recipe, type Upcoming, type Weather } from '../../lib/api'
import { formatTime, getUse24 } from '../../lib/time'
import { WeatherIcon, asOf, splitDay, type byPerson } from './cards'
import type { ResolvedTheme } from '../../lib/api'
import { WallMotion, adventText, countdownText } from '../ThemeDecor'

const part = (h: number) => (h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening')

/** When the wall sits idle: the family's front page. Touch anywhere to go back to the board. */
export default function Screensaver({ now, weather, events, dinner, dinnerRecipe, upcoming, people, verse, theme, leftoverNote, onWake }: {
  now: Date; weather: Weather | null; events: CalendarEvent[]; dinner?: Meal; dinnerRecipe: Recipe | null
  /** 'Leftover chili needs eating today', under the supper */
  leftoverNote?: string | null
  upcoming: Upcoming[]; people: ReturnType<typeof byPerson>; verse: DailyVerse | null
  /** The wall's theme (only on the landscape wall: its motion never runs on a phone) */
  theme?: ResolvedTheme | null; onWake: () => void
}) {
  const r = weather?.reading
  const { ahead, next } = splitDay(events, now)
  const dayAhead = (next ? [next, ...ahead.filter(e => e !== next)] : ahead).slice(0, 3)
  const photo = mediaUrl(dinnerRecipe?.image_url)
  const soon = upcoming[0]
  const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !getUse24() })
  if (theme?.id && theme.greeting) return (
    <HolidaySaver now={now} time={time} weather={weather} next={dayAhead[0]} dinner={dinner} verse={verse} theme={theme} leftoverNote={leftoverNote} onWake={onWake} />
  )
  return (
    <div className="wall-saver" onClick={onWake} role="button" tabIndex={0} aria-label="Screensaver. Touch to go back to the board"
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') onWake() }}>
      <WallMotion theme={theme ?? null} />
      <div className="sv-mast">
        <div className="sv-box">
          {r && r.current.temp != null ? <>
            <WeatherIcon icon={r.current.icon} day={r.current.is_day} className="mx-auto h-[1.6em] w-[1.6em]" />
            <b>{r.current.temp}°</b>{r.current.label}
            {r.today.high != null && <><br />H {r.today.high}° · L {r.today.low}°</>}
            {weather?.stale && <><br />as of {asOf(r.fetched_at)}</>}
          </> : <>WEATHER<b>–</b>not set up</>}
        </div>
        <h2>Today at Home</h2>
        <div className="sv-box">{part(now.getHours()).toUpperCase()}<b>{time.replace(/\s?[AP]M$/i, '')}</b>{now.toLocaleDateString([], { weekday: 'long' })}</div>
      </div>
      <div className="sv-line">
        <span>{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</span>
        <span>{theme?.id ? `${theme.name} edition${theme.countdown?.days ? ` · ${countdownText(theme)}` : ''}` : `${part(now.getHours())} edition`}</span>
      </div>
      <div className="sv-body">
        <div>
          <span className="sv-k">Tonight's supper</span>
          <div className="sv-photo" style={photo ? { backgroundImage: `url("${photo}")` } : undefined}>
            {!photo && <UtensilsCrossed className="h-[3em] w-[3em]" aria-hidden />}
          </div>
          <p className="sv-head" style={{ margin: 0 }}>{dinner ? dinner.title : 'Dinner isn\'t planned yet'}</p>
          {leftoverNote && <p className="sv-left">{leftoverNote}</p>}
        </div>
        <div>
          <span className="sv-k">The day ahead</span>
          {dayAhead.length === 0 ? <p style={{ margin: 0, fontSize: '1.05em' }}>Nothing else on the calendar today.</p> : dayAhead.map(e => (
            <div key={e.id} className="sv-ev">
              <time>{e.all_day ? 'All day' : formatTime(e.start.slice(11, 16), getUse24())}{e === next ? ' · next' : ''}</time>{e.title}
            </div>
          ))}
          {people.length > 0 && <>
            <span className="sv-k" style={{ marginTop: '0.8em' }}>Chore report</span>
            {people.map(p => {
              const d = p.chores.filter(c => c.done_this_period).length
              return <div key={p.name} style={{ fontSize: '1.05em' }}>{p.name} · {d === p.chores.length ? 'all done ✓' : `${d} of ${p.chores.length}`}</div>
            })}
          </>}
        </div>
        <div>
          {soon && <>
            <span className="sv-k">Counting down</span>
            <div className="sv-big">
              {soon.days_left === 0 ? <b aria-hidden>{soon.icon}</b> : <b>{soon.days_left}</b>}
              <span style={{ fontSize: '1.15em' }}>{soon.days_left === 0 ? 'Today:' : soon.days_left === 1 ? 'day until' : 'days until'}<br />{soon.title}</span>
            </div>
          </>}
          {verse?.available && verse.verses?.length ? <>
            <span className="sv-k" style={{ marginTop: '0.8em' }}>Verse of the day</span>
            <p className="wall-verse" style={{ margin: 0 }}>{verse.verses.map(v => v.text).join(' ')}</p>
            <p className="wall-verse-ref" style={{ margin: 0 }}>{verse.reference} · {verse.chosen || verse.version}</p>
          </> : null}
        </div>
      </div>
      <div className="sv-foot"><span>Today at Home</span><span>Touch anywhere for the board</span></div>
    </div>
  )
}

/** A holiday's screensaver: the theme's painting in full, with the greeting written on it like a card. */
function HolidaySaver({ now, time, weather, next, dinner, verse, theme, leftoverNote, onWake }: {
  now: Date; time: string; weather: Weather | null; next?: CalendarEvent; dinner?: Meal; verse: DailyVerse | null
  leftoverNote?: string | null
  theme: ResolvedTheme; onWake: () => void
}) {
  const r = weather?.reading
  const days = theme.countdown?.days
  const verseText = verse?.available && verse.verses?.length ? verse.verses.map(v => v.text).join(' ') : null
  return (
    <div className="wall-saver holiday" onClick={onWake} role="button" tabIndex={0} aria-label="Screensaver. Touch to go back to the board"
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') onWake() }}>
      <div className="hs-shade" />
      <WallMotion theme={theme} />
      <span className="hs-hint">Touch anywhere for the board</span>
      <div className="hs-card">
        <div className="hs-time">{time.replace(/\s?[AP]M$/i, '')}</div>
        <div className="hs-date">{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</div>
        {r && r.current.temp != null && (
          <div className="hs-wx"><WeatherIcon icon={r.current.icon} day={r.current.is_day} className="h-[1.3em] w-[1.3em]" />
            {r.current.temp}° {r.current.label}{r.today.high != null && `, high ${r.today.high}°`}</div>
        )}
        <div className="hs-greet">{days === 0 ? `${theme.greeting}!` : theme.greeting}</div>
        {theme.family_name && <div className="hs-from">from the {theme.family_name}</div>}
        <div className="hs-count">
          {days != null && days > 0 && <><b>{days}</b><span>{days === 1 ? 'sleep until' : 'sleeps until'}<br />{theme.countdown?.title}</span></>}
        </div>
        {adventText(theme.advent, true) && <div className="hs-advent">{adventText(theme.advent, true)}</div>}
      </div>
      <div className="hs-strip">
        <div><small>Supper tonight</small><p>{dinner ? dinner.title : 'Not planned yet'}</p>{leftoverNote && <p className="hs-left">{leftoverNote}</p>}</div>
        <div><small>{next ? (next.all_day ? 'Today' : `Next, at ${formatTime(next.start.slice(11, 16), getUse24())}`) : 'The rest of today'}</small>
          <p>{next ? next.title : 'Nothing else on the calendar'}</p></div>
        <div><small>{verseText ? `${verse?.reference}` : 'Verse of the day'}</small><p className="v">{verseText ?? 'Opens when the Bible is set up'}</p></div>
      </div>
    </div>
  )
}
