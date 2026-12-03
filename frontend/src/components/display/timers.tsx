import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Pause, Play, Plus, X } from 'lucide-react'
import {
  addTimerTime, errorText, getTimers, pauseTimer, resumeTimer, startTimer, stopTimer, type KitchenTimer, type TimerList,
} from '../../lib/api'
import { WallSheet } from './WallSheet'

/** A timer with its end on this device's clock, so it counts down smoothly between polls. */
export interface LiveTimer extends KitchenTimer { endsAt: number }

const LABELS = ['Timer', 'Pasta', 'Oven', 'Eggs', 'Rice', 'Screen time', 'Bath', 'Laundry']
const PRESETS: [number, string, string][] = [
  [60, '1', 'min'], [180, '3', 'min'], [300, '5', 'min'], [600, '10', 'min'],
  [900, '15', 'min'], [1200, '20', 'min'], [1800, '30', 'min'], [3600, '1', 'hour'],
]

export const clockText = (s: number) => {
  s = Math.max(0, Math.round(s))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}
export const leftOf = (t: LiveTimer, now: number) => (t.paused ? t.left : Math.max(0, (t.endsAt - now) / 1000))

// ---- the chime: Web Audio, so it works offline with no sound file. Browsers allow sound only after a touch,
// so the first touch anywhere on the wall unlocks it.
let audio: AudioContext | null = null
export function unlockSound() {
  try {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    audio = audio || new Ctor()
    if (audio.state === 'suspended') audio.resume().catch(() => {})
  } catch { /* no sound on this device */ }
}
function chime() {
  if (!audio) return
  try {
    const now = audio.currentTime
    ;[0, 0.22, 0.44].forEach((dt, i) => {
      const o = audio!.createOscillator(), g = audio!.createGain()
      o.type = 'sine'; o.frequency.value = [880, 1108, 1318][i]
      o.connect(g); g.connect(audio!.destination)
      g.gain.setValueAtTime(0.0001, now + dt)
      g.gain.exponentialRampToValueAtTime(0.3, now + dt + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, now + dt + 0.5)
      o.start(now + dt); o.stop(now + dt + 0.55)
    })
  } catch { /* ignore */ }
}

/** The family's kitchen timers, shared with every screen and with Emerald. */
export function useTimers() {
  const [timers, setTimers] = useState<LiveTimer[]>([])
  const [now, setNow] = useState(() => Date.now())

  const take = useCallback((list: TimerList) => {
    const at = Date.now()
    setTimers(list.timers.map(t => ({ ...t, endsAt: at + t.left * 1000 })))
  }, [])
  const refresh = useCallback(() => getTimers().then(take).catch(() => {}), [take])

  useEffect(() => { refresh() }, [refresh])
  // Poll: quickly while any timer exists (another screen or Emerald may change it), slowly otherwise
  const busy = timers.length > 0
  useEffect(() => {
    const id = setInterval(refresh, busy ? 5000 : 15000)
    return () => clearInterval(id)
  }, [refresh, busy])
  useEffect(() => {
    if (!busy) return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [busy])

  const ringing = timers.filter(t => !t.paused && leftOf(t, now) <= 0)
  const ringKey = ringing.map(t => t.id).join(',')
  useEffect(() => {
    if (!ringKey) return
    chime()
    const id = setInterval(chime, 2500)
    return () => clearInterval(id)
  }, [ringKey])

  const act = useCallback(async (p: Promise<TimerList>) => {
    try { take(await p) } catch (e) { toast.error(errorText(e)); refresh() }
  }, [take, refresh])

  return {
    timers, now, ringing,
    start: (label: string, seconds: number) => act(startTimer(label, seconds)),
    stop: (id: number) => act(stopTimer(id)),
    pause: (id: number) => act(pauseTimer(id)),
    resume: (id: number) => act(resumeTimer(id)),
    addMinute: (id: number) => act(addTimerTime(id, 60)),
  }
}
export type Timers = ReturnType<typeof useTimers>

/** Running timers in the header; tap one to manage it. */
export function TimerChips({ t, onOpen }: { t: Timers; onOpen: () => void }) {
  return (
    <div className="wall-chips">
      {t.timers.map(x => {
        const left = leftOf(x, t.now)
        const ringing = !x.paused && left <= 0
        return (
          <button key={x.id} type="button" onClick={() => (ringing ? t.stop(x.id) : onOpen())}
            className={`wall-chip${x.paused ? ' paused' : ''}${ringing ? ' ringing' : ''}`}
            aria-label={ringing ? `${x.label} is done. Tap to stop` : `${x.label}, ${clockText(left)} left${x.paused ? ', paused' : ''}`}>
            {x.label} {ringing ? 'done!' : clockText(left)}
          </button>
        )
      })}
    </div>
  )
}

/** "Pasta is done!" across the top, until someone touches it. */
export function TimerBanner({ t }: { t: Timers }) {
  const first = t.ringing[0]
  if (!first) return null
  const more = t.ringing.length - 1
  return (
    <button type="button" className="wall-banner" onClick={() => t.stop(first.id)} aria-live="assertive">
      {first.label === 'Timer' ? 'Time is up!' : `${first.label} is done!`}
      <small>Tap to stop{more > 0 ? ` · ${more} more done` : ''}</small>
    </button>
  )
}

/** Start a timer (presets or your own minutes) and manage the running ones. */
export function TimerSheet({ t, onClose }: { t: Timers; onClose: () => void }) {
  const [label, setLabel] = useState('Timer')
  const [custom, setCustom] = useState('')
  const input = useRef<HTMLInputElement>(null)
  async function go(seconds: number) {
    unlockSound()
    await t.start(label, seconds)
    onClose()
  }
  const mins = parseFloat(custom.replace(',', '.'))
  return (
    <WallSheet title="Kitchen timer" onClose={onClose}>
      <div className="wall-scroll">
        {t.timers.length > 0 && <>
          <p className="wall-sub">Running</p>
          {t.timers.map(x => {
            const left = leftOf(x, t.now)
            return (
              <div key={x.id} className="wall-running">
                <b>{clockText(left)}</b><span className="name">{x.label}{x.paused ? ' (paused)' : ''}</span>
                {left > 0 && (x.paused
                  ? <button type="button" className="wall-iconbtn" onClick={() => t.resume(x.id)} aria-label={`Resume ${x.label}`}><Play aria-hidden /></button>
                  : <button type="button" className="wall-iconbtn" onClick={() => t.pause(x.id)} aria-label={`Pause ${x.label}`}><Pause aria-hidden /></button>)}
                <button type="button" className="wall-iconbtn" onClick={() => t.addMinute(x.id)} aria-label={`One more minute on ${x.label}`}><Plus aria-hidden />1</button>
                <button type="button" className="wall-iconbtn" onClick={() => t.stop(x.id)} aria-label={`Stop ${x.label}`}><X aria-hidden /></button>
              </div>
            )
          })}
        </>}
        <p className="wall-sub">What's it for?</p>
        <div className="wall-labels" role="group" aria-label="Timer name">
          {LABELS.map(l => <button key={l} type="button" aria-pressed={label === l} onClick={() => setLabel(l)}>{l}</button>)}
        </div>
        <p className="wall-sub">How long?</p>
        <div className="wall-presets">
          {PRESETS.map(([s, a, b]) => <button key={s} type="button" onClick={() => go(s)}>{a}<small>{b}</small></button>)}
        </div>
        <form className="wall-row" onSubmit={e => { e.preventDefault(); if (mins > 0 && mins <= 1440) go(Math.round(mins * 60)); else input.current?.focus() }}>
          <input ref={input} className="wall-input" inputMode="decimal" placeholder="Minutes" aria-label="Your own number of minutes"
            value={custom} onChange={e => setCustom(e.target.value)} style={{ width: '7em' }} />
          <button type="submit" className="wall-pillbtn" disabled={!(mins > 0 && mins <= 1440)}>Start</button>
        </form>
      </div>
    </WallSheet>
  )
}
