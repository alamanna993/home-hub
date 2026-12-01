import { useEffect, useState } from 'react'
import { BookOpen } from 'lucide-react'
import { getDailyVerse, type DailyVerse as Verse } from '../lib/api'
import { cn } from '../lib/utils'

/** Today's scripture at the top of the dashboard. Hidden where the offline Bible isn't installed. */
export default function DailyVerse() {
  const [verse, setVerse] = useState<Verse | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => { getDailyVerse().then(setVerse).catch(() => setVerse(null)) }, [])
  if (!verse?.available || !verse.verses?.length) return null

  const many = verse.verses.length > 1
  const long = verse.verses.map(v => v.text).join(' ').length > 220
  return (
    <section aria-label="Verse of the day" className="rounded-panel border border-line bg-surface px-4 py-3.5">
      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-honey">
        <BookOpen size={14} aria-hidden /> Verse of the day
      </p>
      <blockquote className={cn('text-[15px] leading-relaxed text-ink', long && !open && 'line-clamp-3')}>
        {verse.verses.map(v => (
          <span key={v.ref}>
            {many && <sup className="mr-0.5 text-[10px] font-medium text-muted tnum">{v.ref}</sup>}
            {v.text}{' '}
          </span>
        ))}
      </blockquote>
      <div className="mt-1.5 flex items-center justify-between gap-3">
        <p className="text-ui text-muted">{verse.reference} · {verse.version}</p>
        {long && (
          <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
            className="rounded-control px-1 text-ui font-medium text-action hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-action">
            {open ? 'Show less' : 'Read all'}
          </button>
        )}
      </div>
    </section>
  )
}
