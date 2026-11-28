import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { ImageOff, Sparkles } from 'lucide-react'
import { Button, ConfirmDialog } from '../../components/ui'
import { drawMissingPhotos, errorText, getPhotoJob, type PhotoJob } from '../../lib/api'
import { cn } from '../../lib/utils'

/** "N recipes don't have a photo yet": show them, or have Emerald draw them all, one at a
 *  time in the background, with progress. `onProgress` reloads the list as pictures land. */
export default function MissingPhotos({ missing, showing, onShow, onProgress }: {
  missing: number
  showing: boolean
  onShow: (on: boolean) => void
  onProgress: () => void
}) {
  const [job, setJob] = useState<PhotoJob | null>(null)
  const [confirming, setConfirming] = useState(false)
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
          if (j.error) toast.error(`Emerald stopped drawing: ${j.error}`, { duration: 10000 })
          else toast.success(`Emerald finished drawing${j.failed ? `, ${j.failed} couldn't be drawn` : ''}.`)
        }
      } catch { /* try again next tick */ }
    }, 4000)
    return () => window.clearInterval(t)
  }, [job?.running]) // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setConfirming(false)
    try {
      const j = await drawMissingPhotos()
      lastDone.current = 0
      setJob(j)
      if (!j.running) toast('Every recipe already has a photo.')
    } catch (e) { toast.error(errorText(e, "Couldn't start drawing")) }
  }

  if (job?.running) {
    const pct = job.total ? Math.round((job.done + job.failed) / job.total * 100) : 0
    return (
      <div className="mb-5 rounded-panel border border-honey/40 bg-honey/[0.07] p-3" role="status" aria-live="polite">
        <p className="flex items-center gap-2 text-sm text-ink">
          <Sparkles size={16} className="shrink-0 animate-pulse text-honey" aria-hidden />
          <span className="min-w-0 flex-1">
            Emerald is drawing pictures: {Math.min(job.done + job.failed + 1, job.total)} of {job.total}
            {job.current && <span className="text-muted">, now {job.current}</span>}
          </span>
        </p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/[0.08]">
          <div className="h-full rounded-full bg-honey transition-[width] duration-500" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1.5 text-xs text-muted">About a minute each. You can keep using HomeHub, or close it; it carries on.</p>
      </div>
    )
  }

  if (missing === 0) return null
  return (
    <div className={cn('mb-5 flex flex-col gap-3 rounded-panel border border-line bg-surface p-3 sm:flex-row sm:items-center')}>
      <p className="flex flex-1 items-center gap-2 text-sm text-ink">
        <ImageOff size={16} className="shrink-0 text-muted" aria-hidden />
        {missing === 1 ? '1 recipe doesn’t have a photo yet.' : `${missing} recipes don’t have a photo yet.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onShow(!showing)} aria-pressed={showing}>{showing ? 'Show all recipes' : 'Show them'}</Button>
        <Button size="sm" icon={Sparkles} onClick={() => setConfirming(true)}>Have Emerald draw them</Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={start}
        title={`Draw ${missing} picture${missing === 1 ? '' : 's'}?`}
        description={`Emerald will draw a realistic picture for each recipe without a photo, one at a time (about a minute each). It uses your ChatGPT plan's picture allowance. Each one is marked "Drawn by Emerald", and you can swap any of them for your own photo later.`}
        confirmLabel="Draw them"
        tone="primary"
      />
    </div>
  )
}
