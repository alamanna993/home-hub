import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { NoteStroke } from '../lib/api'
import { cn } from '../lib/utils'

/** Notes are drawn on a 1600x900 page and scaled to whatever shows them. Sized in em, so the same board works
 *  on a phone and scaled up on the kitchen wall. */
export const NOTE_W = 1600
export const NOTE_H = 900
export const PAPER = '#FFF6C8'
const PENS = [
  { c: '#25282D', name: 'Black' }, { c: '#B42318', name: 'Red' }, { c: '#2F5D9E', name: 'Blue' },
  { c: '#0B7A5A', name: 'Green' }, { c: '#A8701A', name: 'Gold' },
]
const SIZES = [{ w: 7, name: 'Thin' }, { w: 16, name: 'Thick' }]

export function drawStrokes(ctx: CanvasRenderingContext2D, strokes: NoteStroke[], scale: number) {
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const s of strokes) {
    const p = s.p
    if (!p.length) continue
    ctx.strokeStyle = s.c
    ctx.fillStyle = s.c
    ctx.lineWidth = s.w * scale
    if (p.length === 1) {
      ctx.beginPath(); ctx.arc(p[0][0] * scale, p[0][1] * scale, (s.w * scale) / 2, 0, Math.PI * 2); ctx.fill(); continue
    }
    ctx.beginPath()
    ctx.moveTo(p[0][0] * scale, p[0][1] * scale)
    for (let i = 1; i < p.length - 1; i++) {   // smooth: curve through the midpoints
      const mx = ((p[i][0] + p[i + 1][0]) / 2) * scale, my = ((p[i][1] + p[i + 1][1]) / 2) * scale
      ctx.quadraticCurveTo(p[i][0] * scale, p[i][1] * scale, mx, my)
    }
    const last = p[p.length - 1]
    ctx.lineTo(last[0] * scale, last[1] * scale)
    ctx.stroke()
  }
}

/** A note drawn to fit its box (read-only). */
export function NotePreview({ strokes, className }: { strokes: NoteStroke[]; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    const paint = () => {
      const r = cv.getBoundingClientRect()
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      cv.width = Math.max(1, Math.round(r.width * dpr))
      cv.height = Math.max(1, Math.round(r.height * dpr))
      const ctx = cv.getContext('2d')!
      ctx.clearRect(0, 0, cv.width, cv.height)
      // fit the 16:9 page inside the box, centred
      const s = Math.min(cv.width / NOTE_W, cv.height / NOTE_H)
      ctx.save()
      ctx.translate((cv.width - NOTE_W * s) / 2, (cv.height - NOTE_H * s) / 2)
      drawStrokes(ctx, strokes, s)
      ctx.restore()
    }
    paint()
    const ro = new ResizeObserver(paint)
    ro.observe(cv)
    return () => ro.disconnect()
  }, [strokes])
  return <canvas ref={ref} className={className} aria-hidden />
}

/** The drawing board: pens, sizes, undo, clear, and Put it up. */
export default function NoteBoard({ initial = [], onSave, saving, saveLabel = 'Put it up', canvasClassName }: {
  initial?: NoteStroke[]; onSave: (strokes: NoteStroke[]) => void; saving?: boolean; saveLabel?: string
  /** size of the board; full width by default */
  canvasClassName?: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [strokes, setStrokes] = useState<NoteStroke[]>(initial)
  const [pen, setPen] = useState(PENS[0].c)
  const [size, setSize] = useState(SIZES[0].w)
  const live = useRef<NoteStroke | null>(null)

  const redraw = (list: NoteStroke[]) => {
    const cv = ref.current
    if (!cv) return
    const ctx = cv.getContext('2d')!
    ctx.clearRect(0, 0, NOTE_W, NOTE_H)
    drawStrokes(ctx, list, 1)
  }
  useEffect(() => { redraw(strokes) }, [strokes])

  const at = (e: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect()
    return [Math.round(((e.clientX - r.left) * NOTE_W) / r.width * 10) / 10, Math.round(((e.clientY - r.top) * NOTE_H) / r.height * 10) / 10]
  }
  function down(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    e.currentTarget.setPointerCapture(e.pointerId)
    live.current = { c: pen, w: size, p: [at(e)] }
    redraw([...strokes, live.current])
  }
  function move(e: ReactPointerEvent<HTMLCanvasElement>) {
    const s = live.current
    if (!s) return
    const pt = at(e)
    const last = s.p[s.p.length - 1]
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 3) return   // skip tiny moves: smaller notes, smoother lines
    s.p.push(pt)
    const ctx = ref.current!.getContext('2d')!
    ctx.lineCap = 'round'; ctx.strokeStyle = s.c; ctx.lineWidth = s.w
    ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(pt[0], pt[1]); ctx.stroke()
  }
  function up() {
    const s = live.current
    live.current = null
    if (s) setStrokes(list => [...list, s])
  }

  const tool = 'flex min-h-[2.75em] items-center justify-center rounded-full border-2 px-[0.9em] font-semibold'
  return (
    <div className="grid gap-[0.7em]">
      <canvas ref={ref} width={NOTE_W} height={NOTE_H} aria-label="Drawing board: draw with your finger"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        className={cn('aspect-video touch-none rounded-[0.8em] border border-[#EADFA4] shadow-sm', canvasClassName ?? 'w-full')}
        style={{ background: PAPER, cursor: 'crosshair' }} />
      <div className="flex flex-wrap items-center gap-[0.5em]">
        <div className="flex gap-[0.4em]" role="group" aria-label="Pen colour">
          {PENS.map(p => (
            <button key={p.c} type="button" aria-label={p.name} aria-pressed={pen === p.c} onClick={() => setPen(p.c)}
              className={cn('h-[2.4em] w-[2.4em] rounded-full border-[0.2em] ring-1 ring-line', pen === p.c ? 'border-ink' : 'border-surface')}
              style={{ background: p.c }} />
          ))}
        </div>
        <div className="flex gap-[0.4em]" role="group" aria-label="Pen size">
          {SIZES.map(s => (
            <button key={s.w} type="button" aria-pressed={size === s.w} onClick={() => setSize(s.w)}
              className={cn(tool, size === s.w ? 'border-ink bg-ink/[0.06] text-ink' : 'border-line bg-surface text-ink')}>{s.name}</button>
          ))}
        </div>
        <span className="flex-1" />
        <button type="button" className={cn(tool, 'border-line bg-surface text-ink')} disabled={!strokes.length}
          onClick={() => setStrokes(list => list.slice(0, -1))}>Undo</button>
        <button type="button" className={cn(tool, 'border-line bg-surface text-ink')} disabled={!strokes.length}
          onClick={() => setStrokes([])}>Clear</button>
        <button type="button" className={cn(tool, 'border-transparent bg-action text-action-on disabled:opacity-50')}
          disabled={!strokes.length || saving} onClick={() => onSave(strokes)}>{saving ? 'Saving…' : saveLabel}</button>
      </div>
    </div>
  )
}

/** "just now", "20 min ago", "3 h ago", "yesterday", "Mon, Dec 1" */
export function noteAge(iso?: string | null) {
  if (!iso) return ''
  const t = new Date(iso.endsWith('Z') ? iso : iso + 'Z')
  const min = Math.round((Date.now() - t.getTime()) / 60_000)
  if (min < 2) return 'just now'
  if (min < 60) return `${min} min ago`
  if (min < 24 * 60 && t.getDate() === new Date().getDate()) return `${Math.round(min / 60)} h ago`
  const y = new Date(); y.setDate(y.getDate() - 1)
  if (t.toDateString() === y.toDateString()) return 'yesterday'
  return t.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
}
