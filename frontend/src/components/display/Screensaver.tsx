import { UtensilsCrossed } from 'lucide-react'
import { mediaUrl, type CalendarEvent, type DailyVerse, type Meal, type Recipe, type Upcoming, type Weather } from '../../lib/api'
import { formatTime, getUse24 } from '../../lib/time'
import { WeatherIcon, asOf, splitDay, type byPerson } from './cards'
import type { ResolvedTheme } from '../../lib/api'
import { WallMotion, countdownText } from '../ThemeDecor'

const part = (h: number) => (h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening')

/** When the wall sits idle: the family's front page. Touch anywhere to go back to the board. */
export default function Screensaver({ now, weather, events, dinner, dinnerRecipe, upcoming, people, verse, theme, onWake }: {
  now: Date; weather: Weather | null; events: CalendarEvent[]; dinner?: Meal; dinnerRecipe: Recipe | null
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
