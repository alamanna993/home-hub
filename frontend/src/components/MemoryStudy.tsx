import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { errorText, reviewMemoryVerse, type MemoryRating, type MemoryVerse } from '../lib/api'
import { cn } from '../lib/utils'

/** Sized in em, so it reads the same on a phone (16px) and scaled up on the kitchen wall. */
const RATES: { id: MemoryRating; label: string }[] = [
  { id: 'again', label: "Didn't know it" },
  { id: 'almost', label: 'Almost' },
  { id: 'good', label: 'Got it' },
  { id: 'easy', label: 'Easy' },
]

export const gapWords = (days: number) => (days <= 0 ? 'again today' : days === 1 ? 'tomorrow' : `in ${days} days`)

const strip = (w: string) => w.replace(/[^\p{L}\p{N}'’]/gu, '')
function firstLetters(text: string) {
  return text.split(/\s+/).map(w => w.replace(/[\p{L}\p{N}'’]+/gu, m => m[0])).join(' ')
}
function blanks(text: string, level: number) {
  // every 3rd word, then every 2nd: the letters go, the punctuation stays
  return text.split(/\s+/).map((w, n) => (strip(w) && n % (level > 1 ? 2 : 3) === 1 ? w.replace(/[\p{L}\p{N}'’]+/gu, m => '_'.repeat(m.length)) : w)).join(' ')
}

type Hint = 'none' | 'letters' | 'blanks' | 'blanks2' | 'all'

/** One verse to practise: say it, use a hint if needed, then say how it went. */
export default function MemoryStudy({ verse, onRated, who }: { verse: MemoryVerse; onRated: (v: MemoryVerse, rating: MemoryRating) => void; who?: string }) {
  const [hint, setHint] = useState<Hint>('none')
  const [busy, setBusy] = useState(false)
  useEffect(() => setHint('none'), [verse.id])

  const shown = hint === 'all' ? verse.text : hint === 'letters' ? firstLetters(verse.text)
    : hint === 'blanks' ? blanks(verse.text, 1) : hint === 'blanks2' ? blanks(verse.text, 2) : null

  async function rate(r: MemoryRating) {
    setBusy(true)
    try { onRated(await reviewMemoryVerse(verse.id, r), r) } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }

  const hintBtn = 'min-h-[2.75em] rounded-[0.7em] border-2 border-line bg-surface px-[0.9em] font-semibold text-ink'
  return (
    <div className="grid justify-items-center gap-[0.9em] text-center" aria-live="polite">
      {who && <p className="text-[0.8em] font-bold uppercase tracking-[0.12em] text-honey">{who}</p>}
      <h3 className="font-serif text-[1.6em] font-semibold leading-tight text-ink">
        {verse.reference} <span className="font-sans text-[0.55em] font-medium text-muted">{verse.version}</span>
      </h3>
      <p className={cn('min-h-[4.6em] max-w-[34ch] font-serif text-[1.3em] leading-relaxed', shown ? 'text-ink' : 'italic text-muted')}>
        {shown ?? 'Say it from memory. Use a hint if you need one.'}
      </p>
      <div className="flex flex-wrap justify-center gap-[0.5em]">
        <button type="button" className={hintBtn} aria-pressed={hint === 'letters'} onClick={() => setHint('letters')}>First letters</button>
        <button type="button" className={hintBtn} aria-pressed={hint.startsWith('blanks')}
          onClick={() => setHint(h => (h === 'blanks' ? 'blanks2' : 'blanks'))}>{hint === 'blanks' ? 'More blanks' : 'Blanks'}</button>
        <button type="button" className={cn(hintBtn, 'border-transparent bg-action text-action-on')} onClick={() => setHint('all')}>Show it</button>
      </div>
      <div className="grid w-full grid-cols-2 gap-[0.5em] sm:grid-cols-4" role="group" aria-label="How did it go?">
        {RATES.map(r => (
          <button key={r.id} type="button" disabled={busy} onClick={() => rate(r.id)}
            className="min-h-[3.2em] rounded-[0.7em] border-2 border-line bg-canvas px-[0.4em] py-[0.35em] font-semibold leading-tight text-ink disabled:opacity-60">
            {r.label}
            <small className="block text-[0.78em] font-normal text-muted">{gapWords(verse.gaps[r.id])}</small>
          </button>
        ))}
      </div>
    </div>
  )
}
