import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { BookOpen, ChevronDown } from 'lucide-react'
import {
  errorText, getBibleVersions, getDailyVerse, setBibleVersion, type BibleVersions, type DailyVerse as Verse,
} from '../lib/api'
import { cn } from '../lib/utils'

// The verse and the version list are kept on this device too, so the card still shows when HomeHub can't be
// reached for a moment. (The Bible itself lives on the home server, so no internet is ever needed.)
const today = () => new Date().toDateString()
const who = () => { try { return localStorage.getItem('hh_user') || '' } catch { return '' } }
function readSaved<T>(key: string): T | null {
  try { const v = localStorage.getItem(`${key}:${who()}`); return v ? JSON.parse(v) as T : null } catch { return null }
}
function save(key: string, value: unknown) {
  try { localStorage.setItem(`${key}:${who()}`, JSON.stringify(value)) } catch { /* private window: fine */ }
}

/** Today's scripture at the top of the dashboard, in each person's own version. Hidden where there's no Bible. */
export default function DailyVerse() {
  const saved = readSaved<{ day: string; verse: Verse }>('hh_verse')
  const [verse, setVerse] = useState<Verse | null>(saved?.verse ?? null)
  const [stale, setStale] = useState(false)       // showing the copy saved on this device
  const [versions, setVersions] = useState<BibleVersions['versions']>(readSaved<BibleVersions['versions']>('hh_bible_versions') ?? [])
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    getDailyVerse().then(v => {
      setVerse(v); setStale(false)
      if (v.available) save('hh_verse', { day: today(), verse: v })
    }).catch(() => setStale(true))
    getBibleVersions().then(r => { setVersions(r.versions); save('hh_bible_versions', r.versions) }).catch(() => {})
  }, [])

  async function choose(code: string) {
    if (!verse || code === verse.chosen) return
    setBusy(true)
    try {
      const v = await getDailyVerse(code)
      setVerse(v); setStale(false); save('hh_verse', { day: today(), verse: v })
      await setBibleVersion(code)
      toast.success(`Verse of the day in the ${code} from now on`)
    } catch (e) { toast.error(errorText(e, "Couldn't change the version")) } finally { setBusy(false) }
  }

  if (!verse?.available || !verse.verses?.length) return null
  const many = verse.verses.length > 1
  const long = verse.verses.map(v => v.text).join(' ').length > 220
  const oldCopy = stale && saved?.day !== today()
  return (
    <section aria-label="Verse of the day" aria-busy={busy} className="rounded-panel border border-line bg-surface px-4 py-3.5">
      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-honey">
        <BookOpen size={14} aria-hidden /> Verse of the day
      </p>
      <blockquote className={cn('text-[15px] leading-relaxed text-ink transition-opacity', long && !open && 'line-clamp-3', busy && 'opacity-50')}>
        {verse.verses.map(v => (
          <span key={v.ref}>
            {many && <sup className="mr-0.5 text-[10px] font-medium text-muted tnum">{v.ref}</sup>}
            {v.text}{' '}
          </span>
        ))}
      </blockquote>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 items-center gap-1.5 text-ui text-muted">
          <span className="truncate">{verse.reference}</span>
          <span aria-hidden>·</span>
          {versions.length > 1 && !stale ? (
            // The card shows just "ESV ▾"; the native picker (full names) sits invisibly on top of it
            <label className="relative inline-flex items-center gap-0.5 rounded-control border border-line py-0.5 pl-2 pr-1 font-medium text-ink hover:border-ink/30 focus-within:outline focus-within:outline-2 focus-within:outline-action">
              <span aria-hidden>{verse.chosen || verse.version}</span>
              <ChevronDown size={14} aria-hidden className="text-muted" />
              <select value={verse.chosen || verse.version} disabled={busy} onChange={e => choose(e.target.value)}
                aria-label="Bible version for the verse of the day"
                className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0">
                {versions.map(v => <option key={v.code} value={v.code}>{v.code} · {v.name}</option>)}
              </select>
            </label>
          ) : (
            <span>{verse.version}</span>
          )}
        </div>
        {long && (
          <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
            className="rounded-control px-1 text-ui font-medium text-action hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-action">
            {open ? 'Show less' : 'Read all'}
          </button>
        )}
      </div>
      {stale && (
        <p className="mt-1.5 text-xs text-muted">
          {oldCopy ? "Can't reach HomeHub right now. This is the last verse saved on this device." : 'Saved on this device. HomeHub isn’t answering right now.'}
        </p>
      )}
    </section>
  )
}
