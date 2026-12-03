import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { MapPin, Search, Trash2 } from 'lucide-react'
import {
  createCountdown, deleteCountdown, errorText, findPlaces, getCountdowns, getDisplayConfig, getWeather, saveDisplayConfig,
  type Countdown, type DisplayConfig, type Place, type Weather,
} from '../lib/api'
import { Button, Field, IconButton, Input, Panel, Select } from './ui'

const IDLE = [0, 1, 2, 5, 10, 15, 30, 60]

/** Settings → Kitchen display: where the weather is for, the screensaver, holidays, and the family's countdowns. */
export default function KitchenDisplaySettings() {
  const [cfg, setCfg] = useState<DisplayConfig | null>(null)
  const [weather, setWeather] = useState<Weather | null>(null)
  const [q, setQ] = useState('')
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [countdowns, setCountdowns] = useState<Countdown[]>([])
  const [title, setTitle] = useState('')
  const [day, setDay] = useState('')

  const loadWeather = () => getWeather().then(setWeather).catch(() => {})
  const loadCountdowns = () => getCountdowns().then(setCountdowns).catch(() => {})
  useEffect(() => {
    getDisplayConfig().then(setCfg).catch(() => {})
    loadWeather(); loadCountdowns()
  }, [])

  async function save(patch: Parameters<typeof saveDisplayConfig>[0], done = 'Saved') {
    try { setCfg(await saveDisplayConfig(patch)); toast.success(done); loadWeather() }
    catch (e) { toast.error(errorText(e, "Couldn't save")) }
  }
  async function search(e: FormEvent) {
    e.preventDefault()
    if (q.trim().length < 2) return
    setSearching(true)
    try { setPlaces(await findPlaces(q.trim())) } catch (err) { toast.error(errorText(err)); setPlaces(null) } finally { setSearching(false) }
  }
  async function pick(p: Place) {
    await save({ weather_place: p.label, weather_lat: p.lat, weather_lon: p.lon }, `Weather for ${p.label}`)
    setPlaces(null); setQ('')
  }
  async function addCountdown(e: FormEvent) {
    e.preventDefault()
    if (!title.trim() || !day) return
    try { await createCountdown({ title: title.trim(), day }); setTitle(''); setDay(''); loadCountdowns(); toast.success('Countdown added') }
    catch (err) { toast.error(errorText(err)) }
  }

  if (!cfg) return null
  const r = weather?.reading
  const today = new Date()
  const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  return (
    <>
      <Panel title="Kitchen display" description={<>The big screen for a tablet or TV in the kitchen. Open it on that screen: <Link className="text-action underline" to="/display">Kitchen display</Link>.</>}>
        <div className="space-y-5">
          <div className="space-y-2">
            <p className="text-ui font-medium text-ink">Weather</p>
            {cfg.weather_set ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <MapPin size={16} aria-hidden className="text-muted" />
                <span className="font-medium">{cfg.weather_place}</span>
                {r && r.current.temp != null && <span className="text-muted">· {r.current.temp}° {r.current.label.toLowerCase()} now</span>}
                {weather?.stale && <span className="text-warn">· last reading is old (no internet?)</span>}
                <Button size="sm" variant="ghost" onClick={() => save({ weather_place: '' }, 'Weather turned off')}>Remove</Button>
              </div>
            ) : <p className="text-sm text-muted">Not set. Search for your town; only the town's position is stored.</p>}
            <form onSubmit={search} className="flex gap-2">
              <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Town or city" aria-label="Town or city" className="flex-1" />
              <Button type="submit" icon={Search} loading={searching} disabled={q.trim().length < 2}>Find</Button>
            </form>
            {places && (places.length === 0 ? <p className="text-sm text-muted">No town by that name.</p> : (
              <ul className="divide-y divide-line rounded-control border border-line">
                {places.map(p => (
                  <li key={`${p.lat},${p.lon}`}>
                    <button type="button" onClick={() => pick(p)} className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm hover:bg-ink/[0.04]">
                      <MapPin size={15} aria-hidden className="text-muted" />{p.label}
                    </button>
                  </li>
                ))}
              </ul>
            ))}
            <p className="text-xs text-muted">From Open-Meteo, every 30 minutes. With the internet down the display keeps the last reading and shows its time.</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Temperature">
              <Select value={cfg.weather_units} onChange={e => save({ weather_units: e.target.value as 'f' | 'c' })}>
                <option value="f">°F</option><option value="c">°C</option>
              </Select>
            </Field>
            <Field label="Screensaver after" hint="A front page with today, dinner and a countdown. Never at night.">
              <Select value={String(cfg.idle_minutes)} onChange={e => save({ idle_minutes: Number(e.target.value) })}>
                {IDLE.map(n => <option key={n} value={n}>{n === 0 ? 'Never' : `${n} minute${n > 1 ? 's' : ''} idle`}</option>)}
              </Select>
            </Field>
            <Field label="Holiday countdowns" hint="Christmas, Easter, Thanksgiving… in the two months before.">
              <Select value={cfg.holidays ? 'on' : 'off'} onChange={e => save({ holidays: e.target.value === 'on' })}>
                <option value="on">Show</option><option value="off">Hide</option>
              </Select>
            </Field>
          </div>
        </div>
      </Panel>

      <Panel title="Countdowns" description="Shown on the kitchen display. Birthdays come from each person on the Chores page.">
        <div className="space-y-3">
          {countdowns.length === 0 ? <p className="text-sm text-muted">None yet.</p> : (
            <ul className="divide-y divide-line">
              {countdowns.map(c => (
                <li key={c.id} className="flex min-h-11 items-center gap-3 text-sm">
                  <span className="flex-1">{c.icon ? `${c.icon} ` : ''}{c.title}</span>
                  <span className="text-muted tnum">{new Date(c.day + 'T12:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} · {c.days_left === 0 ? 'today' : `${c.days_left} days`}</span>
                  <IconButton icon={Trash2} label={`Remove ${c.title}`} size="sm"
                    onClick={async () => { try { await deleteCountdown(c.id); loadCountdowns() } catch (e) { toast.error(errorText(e)) } }} />
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={addCountdown} className="flex flex-col gap-2 sm:flex-row">
            <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="Road trip, Grandma visits…" aria-label="Countdown name" className="flex-1" maxLength={120} />
            <Input type="date" value={day} min={ymd} onChange={e => setDay(e.target.value)} aria-label="Day" className="sm:w-44" />
            <Button type="submit" disabled={!title.trim() || !day}>Add</Button>
          </form>
        </div>
      </Panel>
    </>
  )
}
