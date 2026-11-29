import { useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Camera, ExternalLink, Globe, Image as ImageIcon, Pencil, Sparkles, Trash2 } from 'lucide-react'
import { Button, ConfirmDialog, IconButton, Menu } from '../../components/ui'
import { downscale } from '../../components/PhotoPicker'
import {
  drawRecipePhoto, errorText, findRecipePhoto, mediaUrl, setRecipePhoto, uploadPhoto, type Recipe,
} from '../../lib/api'
import { cn } from '../../lib/utils'
import { hostOf } from './shared'

type Busy = null | 'saving' | 'drawing' | 'finding'
type Ask = null | 'draw' | 'find' | 'remove'

/** The recipe's picture, with ways to add or change it right here: take a photo, choose
 *  one, have Emerald find one online, or have Emerald draw one. A found photo credits its
 *  page; a drawn one says it was drawn. */
export default function RecipePhoto({ recipe: r, onChange, className }: {
  recipe: Recipe
  onChange: (r: Recipe) => void
  className?: string
}) {
  const camera = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [broken, setBroken] = useState(false)
  const [ask, setAsk] = useState<Ask>(null)
  const own = !!r.image_url && r.image_source !== 'ai' && r.image_source !== 'web'

  async function pick(file?: File) {
    if (!file) return
    setBusy('saving')
    try {
      const url = await uploadPhoto(await downscale(file), file.name.replace(/\.\w+$/, '') + '.jpg')
      onChange(await setRecipePhoto(r.id, url)); setBroken(false)
      toast.success('Photo added')
    } catch (e) { toast.error(errorText(e, "Couldn't use that photo")) }
    finally { setBusy(null) }
  }

  async function draw() {
    setBusy('drawing')
    try { onChange(await drawRecipePhoto(r.id)); setBroken(false); toast.success('Emerald drew a picture') }
    catch (e) { toast.error(errorText(e, "Emerald couldn't draw a picture just now")) }
    finally { setBusy(null) }
  }

  async function find() {
    setBusy('finding')
    try {
      const next = await findRecipePhoto(r.id)
      onChange(next); setBroken(false)
      toast.success(`Found a photo on ${hostOf(next.image_credit_url) || 'the web'}`)
    } catch (e) { toast.error(errorText(e, "Emerald couldn't find a photo just now"), { duration: 7000 }) }
    finally { setBusy(null) }
  }

  async function remove() {
    setBusy('saving')
    try { onChange(await setRecipePhoto(r.id, null)) }
    catch (e) { toast.error(errorText(e)) }
    finally { setBusy(null) }
  }

  // A family photo can't be got back once it's gone, so those actions ask first
  const guard = (what: Exclude<Ask, null>, run: () => void) => () => (own ? setAsk(what) : run())

  const src = !broken ? mediaUrl(r.image_url) : null
  const inputs = <>
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }} />
    <input ref={files} type="file" accept="image/*" hidden onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }} />
  </>
  const overlay = busy && (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-surface/80 px-4 text-center" role="status">
      {busy === 'drawing' && <Sparkles size={22} className="animate-pulse text-honey" aria-hidden />}
      {busy === 'finding' && <Globe size={22} className="animate-pulse text-action" aria-hidden />}
      <span className="text-sm font-medium text-ink">
        {busy === 'drawing' ? 'Emerald is drawing…' : busy === 'finding' ? 'Emerald is looking online…' : 'Saving…'}
      </span>
      {busy !== 'saving' && <span className="text-xs text-muted">This takes about a minute</span>}
    </div>
  )
  const frame = 'relative aspect-[4/3] w-full overflow-hidden rounded-panel border lg:w-80'
  const site = r.image_source === 'web' ? hostOf(r.image_credit_url) : null

  if (!src) {
    return (
      <div className={cn(frame, 'border-dashed border-line bg-canvas', className)}>
        <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
          <ImageIcon size={28} className="text-muted" aria-hidden />
          <div>
            <p className="text-sm font-medium text-ink">Add a photo</p>
            <p className="text-xs text-muted">It shows here and in the PDF cookbook</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" icon={Camera} onClick={() => camera.current?.click()} disabled={!!busy}>Take photo</Button>
            <Button size="sm" icon={ImageIcon} onClick={() => files.current?.click()} disabled={!!busy}>Choose</Button>
            <Button size="sm" icon={Globe} onClick={find} disabled={!!busy}>Find one online</Button>
            <Button size="sm" icon={Sparkles} onClick={draw} disabled={!!busy}>Let Emerald draw one</Button>
          </div>
        </div>
        {overlay}
        {inputs}
      </div>
    )
  }

  return (
    <div className={cn(frame, 'border-line', className)}>
      <img src={src} alt={r.title} className="h-full w-full object-cover" onError={() => setBroken(true)} />
      {r.image_source === 'ai' && (
        <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-surface/90 px-2 py-0.5 text-xs font-medium text-ink shadow-sm">
          <Sparkles size={12} className="text-honey" aria-hidden /> Drawn by Emerald
        </span>
      )}
      {site && r.image_credit_url && (
        <a href={r.image_credit_url} target="_blank" rel="noreferrer"
          className="absolute bottom-2 left-2 inline-flex max-w-[85%] items-center gap-1 truncate rounded-full bg-surface/90 px-2 py-0.5 text-xs font-medium text-ink shadow-sm hover:underline">
          Photo: {site} <ExternalLink size={11} aria-hidden />
        </a>
      )}
      <div className="absolute right-2 top-2">
        <Menu label="Change photo"
          trigger={<IconButton icon={Pencil} label="Change photo" variant="secondary" size="sm" disabled={!!busy} />}
          items={[
            { label: 'Take a new photo', icon: Camera, onSelect: () => camera.current?.click() },
            { label: 'Choose a photo', icon: ImageIcon, onSelect: () => files.current?.click() },
            { label: r.image_source === 'web' ? 'Find a different one online' : 'Find one online', icon: Globe,
              onSelect: guard('find', find) },
            { label: r.image_source === 'ai' ? 'Have Emerald draw it again' : 'Have Emerald draw one', icon: Sparkles,
              onSelect: guard('draw', draw) },
            { separator: true },
            { label: 'Remove photo', icon: Trash2, danger: true, onSelect: guard('remove', remove) },
          ]} />
      </div>
      {overlay}
      {inputs}
      <ConfirmDialog
        open={ask !== null}
        onClose={() => setAsk(null)}
        onConfirm={() => { const a = ask; setAsk(null); return a === 'draw' ? draw() : a === 'find' ? find() : remove() }}
        title={ask === 'remove' ? 'Remove this photo?' : 'Replace your photo?'}
        description={ask === 'remove'
          ? 'The photo will be removed from this recipe and won’t be kept.'
          : `Emerald will ${ask === 'draw' ? 'draw a picture' : 'find a photo online'} to use instead. Your photo won’t be kept.`}
        confirmLabel={ask === 'remove' ? 'Remove' : 'Replace it'}
      />
    </div>
  )
}
