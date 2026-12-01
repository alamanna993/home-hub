import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Camera, ImagePlus, Loader2, ScanBarcode, Search, Sparkles, Star, Trash2, X } from 'lucide-react'
import { Button, IconButton, Input, Select } from '../ui'
import { errorText } from '../../lib/api'
import { downscale } from '../PhotoPicker'
import {
  analyzeMeal, deleteSavedFood, deleteSavedMeal, getRecentFoods, getSavedFoods, getSavedMeals, lookupBarcode, round,
  scaleHit, searchFoods, type Estimate, type FoodBits, type FoodHit, type SavedFood, type SavedMeal,
} from '../../lib/diary'
import { cn } from '../../lib/utils'

/** Where a draft came from, so the diary can say "estimate" next to AI guesses */
export type Source = 'photo' | 'ai' | 'search' | 'barcode' | 'saved'
export interface Found { foods: FoodBits[]; source: Source; photo_url?: string | null; note?: string; rough?: boolean[] }

const camera = typeof window !== 'undefined' && window.isSecureContext && 'BarcodeDetector' in window

// ---- Ask Emerald: a photo, some words, or both -----------------------------
export function AskTab({ onFound }: { onFound: (f: Found) => void }) {
  const [text, setText] = useState('')
  const [photo, setPhoto] = useState<Blob | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [secs, setSecs] = useState(0)
  const [msg, setMsg] = useState('')
  const takeRef = useRef<HTMLInputElement>(null)
  const pickRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  useEffect(() => {
    if (!busy) return
    setSecs(0)
    const t = setInterval(() => setSecs(s => s + 1), 1000)
    return () => clearInterval(t)
  }, [busy])

  async function choose(file?: File) {
    if (!file) return
    setMsg('')
    const small = await downscale(file)
    if (preview) URL.revokeObjectURL(preview)
    setPhoto(small); setPreview(URL.createObjectURL(small))
  }

  async function estimate() {
    if (!photo && !text.trim()) { setMsg('Add a photo, or describe what you ate.'); return }
    setBusy(true); setMsg('')
    try {
      const r: Estimate = await analyzeMeal(text.trim(), photo)
      if (!r.is_food) { setMsg(r.note || "That doesn't look like food. Try another photo, or describe it in words."); return }
      onFound({ foods: r.foods, source: photo ? 'photo' : 'ai', photo_url: r.photo_url, note: r.note,
        rough: r.foods.map(f => f.confidence === 'low') })
    } catch (e) { setMsg(errorText(e, "Emerald couldn't work that out. Try again, or type it in.")) }
    finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      <p className="text-ui text-muted">Snap your plate, describe it, or both. Emerald estimates the calories, carbs, protein and fat, and you check them before anything is saved.</p>
      <input ref={takeRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} onChange={e => { choose(e.target.files?.[0]); e.target.value = '' }} />
      <input ref={pickRef} type="file" accept="image/*" className="sr-only" tabIndex={-1} onChange={e => { choose(e.target.files?.[0]); e.target.value = '' }} />
      {preview ? (
        <div className="relative overflow-hidden rounded-panel border border-line">
          <img src={preview} alt="Your meal" className="max-h-56 w-full object-cover" />
          <IconButton icon={X} label="Remove the photo" size="sm" variant="secondary" className="absolute right-2 top-2" onClick={() => { setPhoto(null); setPreview(null) }} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <Button icon={Camera} onClick={() => takeRef.current?.click()}>Take a photo</Button>
          <Button icon={ImagePlus} onClick={() => pickRef.current?.click()}>Choose a photo</Button>
        </div>
      )}
      <label className="block">
        <span className="text-ui font-medium text-ink">{photo ? 'Anything to add?' : 'Or describe it'}</span>
        <textarea value={text} onChange={e => setText(e.target.value)} rows={3} maxLength={1000}
          placeholder={photo ? 'e.g. two slices, dressing on the side' : 'e.g. two scrambled eggs, buttered toast and a small latte'}
          className="mt-1.5 w-full rounded-control border border-line bg-surface px-3 py-2.5 text-sm text-ink placeholder:text-muted/80 focus:border-action focus:outline-none focus:ring-2 focus:ring-action/25" />
      </label>
      {msg && <p role="alert" className="text-ui text-danger">{msg}</p>}
      <Button variant="primary" className="w-full" icon={Sparkles} loading={busy} onClick={estimate}>
        {busy ? `Looking… ${secs}s` : 'Estimate'}
      </Button>
      {busy && <p className="text-center text-xs text-muted">Photos can take up to a minute.</p>}
    </div>
  )
}

// ---- Barcode camera (only where the browser can read barcodes) --------------
function Scanner({ onCode, onClose }: { onCode: (c: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let stop = false
    let stream: MediaStream | null = null
    let timer: ReturnType<typeof setInterval> | undefined
    ;(async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (stop || !video.current) { stream.getTracks().forEach(t => t.stop()); return }
        video.current.srcObject = stream
        await video.current.play()
        const detector = new (window as any).BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] })
        timer = setInterval(async () => {
          try {
            const codes = await detector.detect(video.current!)
            if (codes[0]?.rawValue) onCode(codes[0].rawValue)
          } catch { /* a frame that can't be read: try the next one */ }
        }, 350)
      } catch { setErr("The camera isn't available. Type the number under the barcode instead.") }
    })()
    return () => { stop = true; if (timer) clearInterval(timer); stream?.getTracks().forEach(t => t.stop()) }
  }, [onCode])
  return (
    <div className="relative overflow-hidden rounded-panel border border-line bg-black">
      {err ? <p className="p-4 text-ui text-white">{err}</p> : <video ref={video} playsInline muted className="h-48 w-full object-cover" />}
      <IconButton icon={X} label="Close the camera" size="sm" variant="secondary" className="absolute right-2 top-2" onClick={onClose} />
      {!err && <p className="absolute inset-x-0 bottom-2 text-center text-xs text-white">Point at the barcode</p>}
    </div>
  )
}

// ---- Search the food database, or a barcode --------------------------------
export function SearchTab({ onFound }: { onFound: (f: Found) => void }) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<FoodHit[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const [qty, setQty] = useState('1')
  const [by, setBy] = useState<'serving' | 'g'>('serving')
  const [code, setCode] = useState('')
  const [scanning, setScanning] = useState(false)
  const [looking, setLooking] = useState(false)
  const [viaCode, setViaCode] = useState(false)   // the food came from a barcode, not the name search

  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) { setHits(null); setError(''); return }
    setLoading(true); setViaCode(false)
    const id = setTimeout(() => {
      searchFoods(term).then(r => { setHits(r); setError('') }).catch(e => setError(errorText(e)))
        .finally(() => setLoading(false))
    }, 450)
    return () => { clearTimeout(id); setLoading(false) }
  }, [q])

  function pick(h: FoodHit, i: number) {
    setOpen(open === i ? null : i); setBy(h.serving_g ? 'serving' : 'g'); setQty(h.serving_g ? '1' : '100')
  }
  function add(h: FoodHit, source: Source) {
    const n = Number(qty)
    if (!(n > 0)) { toast.error('How much?'); return }
    onFound({ foods: [scaleHit(h, n, by)], source })
  }
  async function lookup(c = code) {
    const digits = c.replace(/\D/g, '')
    if (digits.length < 6) { toast.error('A barcode is 8 to 13 digits'); return }
    setLooking(true); setScanning(false)
    try {
      const h = await lookupBarcode(digits)
      setViaCode(true)
      setHits([h]); setOpen(0); setBy(h.serving_g ? 'serving' : 'g'); setQty(h.serving_g ? '1' : '100'); setError('')
    } catch (e) { setHits(null); setError(errorText(e, "Couldn't look that up")) }
    finally { setLooking(false) }
  }

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
        <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search foods, e.g. Greek yogurt" className="pl-9" aria-label="Search foods" />
      </div>
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); lookup() }}>
        <Input inputMode="numeric" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} placeholder="Barcode number" aria-label="Barcode number" maxLength={14} />
        <Button type="submit" loading={looking} disabled={code.length < 6}>Look up</Button>
        {camera && <IconButton icon={ScanBarcode} label="Scan a barcode with the camera" variant="secondary" onClick={() => setScanning(s => !s)} className="h-11 w-11 shrink-0 lg:h-10 lg:w-10" />}
      </form>
      {scanning && <Scanner onClose={() => setScanning(false)} onCode={c => { setCode(c); lookup(c) }} />}
      {error && <p role="alert" className="text-ui text-danger">{error}</p>}
      {loading && <p className="flex items-center gap-2 text-ui text-muted"><Loader2 size={14} className="animate-spin" aria-hidden />Searching…</p>}
      {hits && hits.length === 0 && !loading && <p className="text-ui text-muted">Nothing found. Try fewer words, or type the food in by hand.</p>}
      {hits && hits.length > 0 && (
        <ul className="divide-y divide-line overflow-hidden rounded-panel border border-line">
          {hits.map((h, i) => {
            const per = h.serving_g ? Math.round(h.per100.kcal * h.serving_g / 100) : Math.round(h.per100.kcal)
            return (
              <li key={`${h.code}-${i}`}>
                <button type="button" onClick={() => pick(h, i)} aria-expanded={open === i} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-ink/[0.04]">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">{h.name}</span>
                    <span className="block truncate text-ui text-muted">{[h.brand, h.serving_label].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="tnum shrink-0 text-ui text-muted">{per} kcal{h.serving_g ? '' : ' /100 g'}</span>
                </button>
                {open === i && (
                  <div className="flex flex-wrap items-center gap-2 bg-ink/[0.03] px-3 py-2.5">
                    <Input inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} className="w-24" aria-label="Amount" />
                    <Select value={by} onChange={e => { const v = e.target.value as 'serving' | 'g'; setBy(v); setQty(v === 'g' ? String(Math.round(h.serving_g ?? 100)) : '1') }} className="w-36" aria-label="Unit">
                      {h.serving_g && <option value="serving">serving{h.serving_label ? ` (${h.serving_label})` : ''}</option>}
                      <option value="g">grams</option>
                    </Select>
                    <Button variant="primary" onClick={() => add(h, viaCode ? 'barcode' : 'search')}>Add</Button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-xs text-muted">Food data from Open Food Facts, a free community database. Check it against the package if it matters.</p>
    </div>
  )
}

// ---- Saved foods, saved meals, and what you ate lately ----------------------
export function SavedTab({ onFound }: { onFound: (f: Found) => void }) {
  const [foods, setFoods] = useState<SavedFood[] | null>(null)
  const [meals, setMeals] = useState<SavedMeal[] | null>(null)
  const [recent, setRecent] = useState<FoodBits[] | null>(null)
  const load = () => {
    getSavedFoods().then(setFoods).catch(() => setFoods([]))
    getSavedMeals().then(setMeals).catch(() => setMeals([]))
    getRecentFoods().then(setRecent).catch(() => setRecent([]))
  }
  useEffect(load, [])

  async function remove(kind: 'food' | 'meal', id: number) {
    try { await (kind === 'food' ? deleteSavedFood(id) : deleteSavedMeal(id)); load() } catch (e) { toast.error(errorText(e)) }
  }
  const row = (key: string | number, b: FoodBits, onTap: () => void, onDelete?: () => void, sub?: string) => (
    <li key={key} className="flex items-center gap-2 px-3 py-2">
      <button type="button" onClick={onTap} className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-medium text-ink">{b.name}</span>
        <span className="block truncate text-ui text-muted">{sub ?? b.amount ?? ''}</span>
      </button>
      <span className="tnum shrink-0 text-ui text-muted">{round(b.kcal)} kcal</span>
      {onDelete && <IconButton icon={Trash2} label={`Remove ${b.name}`} size="sm" onClick={onDelete} />}
    </li>
  )
  const empty = foods && meals && recent && !foods.length && !meals.length && !recent.length

  return (
    <div className="space-y-5">
      {!foods && <p className="flex items-center gap-2 text-ui text-muted"><Loader2 size={14} className="animate-spin" aria-hidden />Loading…</p>}
      {empty && <p className="text-ui text-muted">Nothing here yet. Foods you log show up as Recent, and you can star any food to keep it, or save a whole meal from the ⋯ menu on the Today page.</p>}
      {!!meals?.length && (
        <section><h3 className="mb-1.5 text-xs font-medium text-muted">My meals</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-panel border border-line">
            {meals.map(m => row(m.id, { name: m.name, amount: null, kcal: m.kcal, protein: 0, carbs: 0, fat: 0, fiber: null, sugar: null },
              () => onFound({ foods: m.items, source: 'saved' }), () => remove('meal', m.id), `${m.items.length} food${m.items.length === 1 ? '' : 's'}`))}
          </ul></section>
      )}
      {!!foods?.length && (
        <section><h3 className="mb-1.5 flex items-center gap-1 text-xs font-medium text-muted"><Star size={12} aria-hidden />My foods</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-panel border border-line">
            {foods.map(f => row(f.id, f, () => onFound({ foods: [f], source: 'saved' }), () => remove('food', f.id)))}
          </ul></section>
      )}
      {!!recent?.length && (
        <section><h3 className="mb-1.5 text-xs font-medium text-muted">Recent</h3>
          <ul className={cn('divide-y divide-line overflow-hidden rounded-panel border border-line')}>
            {recent.map((f, i) => row(i, f, () => onFound({ foods: [f], source: 'saved' })))}
          </ul></section>
      )}
    </div>
  )
}
