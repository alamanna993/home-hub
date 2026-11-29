import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Globe, ImageOff, Sparkles } from 'lucide-react'
import { Button, Dialog } from '../../components/ui'
import { errorText, fillMissingPhotos, getPhotoJob, type PhotoJob, type PhotoMode } from '../../lib/api'
import { cn } from '../../lib/utils'

const CHOICES: { id: PhotoMode; label: string; hint: string }[] = [
  { id: 'web_then_ai', label: 'Find real photos online, and draw any it can’t find',
    hint: 'Each found photo links to the site it came from.' },
  { id: 'web', label: 'Only find real photos online', hint: 'Recipes it can’t find a photo for stay as they are.' },
  { id: 'ai', label: 'Have Emerald draw them all', hint: 'Each one is marked “Drawn by Emerald”.' },
]

function summary(j: PhotoJob) {
  const parts = []
  if (j.found) parts.push(`found ${j.found} online`)
  if (j.drawn) parts.push(`drew ${j.drawn}`)
  if (j.not_found) parts.push(`couldn’t find ${j.not_found}`)
  if (j.failed) parts.push(`${j.failed} went wrong`)
  return parts.length ? `Emerald ${parts.join(', ')}.` : 'Emerald is done.'
}

/** "N recipes don't have a photo yet": show them, or have Emerald find or draw them, one at
 *  a time in the background, with progress. `onProgress` reloads the list as photos land. */
export default function MissingPhotos({ missing, showing, onShow, onProgress }: {
  missing: number
  showing: boolean
  onShow: (on: boolean) => void
  onProgress: () => void
}) {
  const [job, setJob] = useState<PhotoJob | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [mode, setMode] = useState<PhotoMode>('web_then_ai')
  const [starting, setStarting] = useState(false)
  const lastDone = useRef(0)

  // Pick up a job that's already running (started on another device, or before a reload)
  useEffect(() => { getPhotoJob().then(j => { if (j.running) { lastDone.current = j.done; setJob(j) } }).catch(() => {}) }, [])

  useEffect(() => {
    if (!job?.running) return
    const t = window.setInterval(async () => {
      try {
        const j = await getPhotoJob()
        if (j.done !== lastDone.current) { lastDone.current = j.done; onProgress() }
        setJob(j)
        if (!j.running) {
          onProgress()
          if (j.error) toast.error(`${summary(j)} It stopped early: ${j.error}`, { duration: 10000 })
          else toast.success(summary(j), { duration: 7000 })
        }
      } catch { /* try again next tick */ }
    }, 4000)
    return () => window.clearInterval(t)
  }, [job?.running]) // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setStarting(true)
    try {
      const j = await fillMissingPhotos(mode)
      lastDone.current = 0
      setJob(j)
      setChoosing(false)
      if (!j.running) toast('Every recipe already has a photo.')
    } catch (e) { toast.error(errorText(e, "Couldn't start")) }
    finally { setStarting(false) }
  }

  if (job?.running) {
    const handled = job.done + job.failed
    const pct = job.total ? Math.round(handled / job.total * 100) : 0
    const verb = job.mode === 'ai' ? 'drawing pictures' : 'getting photos'
    return (
      <div className="mb-5 rounded-panel border border-honey/40 bg-honey/[0.07] p-3" role="status" aria-live="polite">
        <p className="flex items-center gap-2 text-sm text-ink">
          {job.mode === 'ai'
            ? <Sparkles size={16} className="shrink-0 animate-pulse text-honey" aria-hidden />
            : <Globe size={16} className="shrink-0 animate-pulse text-action" aria-hidden />}
          <span className="min-w-0 flex-1">
            Emerald is {verb}: {Math.min(handled + 1, job.total)} of {job.total}
            {job.current && <span className="text-muted">, now {job.current}</span>}
          </span>
        </p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/[0.08]">
          <div className="h-full rounded-full bg-honey transition-[width] duration-500" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1.5 text-xs text-muted">
          {job.found || job.drawn ? `${summary(job)} ` : ''}About a minute each. You can keep using HomeHub, or close it; it carries on.
        </p>
      </div>
    )
  }

  if (missing === 0) return null
  return (
    <div className="mb-5 flex flex-col gap-3 rounded-panel border border-line bg-surface p-3 sm:flex-row sm:items-center">
      <p className="flex flex-1 items-center gap-2 text-sm text-ink">
        <ImageOff size={16} className="shrink-0 text-muted" aria-hidden />
        {missing === 1 ? '1 recipe doesn’t have a photo yet.' : `${missing} recipes don’t have a photo yet.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onShow(!showing)} aria-pressed={showing}>{showing ? 'Show all recipes' : 'Show them'}</Button>
        <Button size="sm" icon={Globe} onClick={() => setChoosing(true)}>Get photos</Button>
      </div>
      <Dialog
        open={choosing}
        onClose={() => setChoosing(false)}
        title={`Photos for ${missing} recipe${missing === 1 ? '' : 's'}`}
        description="Emerald works through them one at a time, about a minute each, using your ChatGPT plan. You can swap any of them for your own photo later."
        footer={<>
          <Button onClick={() => setChoosing(false)}>Cancel</Button>
          <Button variant="primary" loading={starting} onClick={start}>Start</Button>
        </>}
      >
        <fieldset className="space-y-2">
          <legend className="sr-only">How to get the photos</legend>
          {CHOICES.map(c => (
            <label key={c.id} className={cn(
              'flex cursor-pointer items-start gap-3 rounded-control border px-3 py-2.5',
              mode === c.id ? 'border-action bg-action/[0.06]' : 'border-line',
            )}>
              <input type="radio" name="photo-mode" checked={mode === c.id} onChange={() => setMode(c.id)}
                className="mt-0.5 h-5 w-5 shrink-0 accent-[rgb(var(--action))]" />
              <span>
                <span className="block text-sm text-ink">{c.label}</span>
                <span className="block text-xs text-muted">{c.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="mt-3 text-xs text-muted">
          Photos found online belong to the sites they come from. They&rsquo;re fine for your family&rsquo;s own cookbook, but don&rsquo;t share them publicly.
        </p>
      </Dialog>
    </div>
  )
}
