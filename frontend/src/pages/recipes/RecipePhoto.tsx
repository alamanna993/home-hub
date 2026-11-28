import { useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Camera, Image as ImageIcon, Pencil, Sparkles, Trash2 } from 'lucide-react'
import { Button, ConfirmDialog, IconButton, Menu } from '../../components/ui'
import { downscale } from '../../components/PhotoPicker'
import { drawRecipePhoto, errorText, mediaUrl, setRecipePhoto, uploadPhoto, type Recipe } from '../../lib/api'
import { cn } from '../../lib/utils'

/** The recipe's picture, with ways to add or change it right here: take a photo, choose
 *  one, or have Emerald draw one. A picture Emerald drew is labelled as such. */
export default function RecipePhoto({ recipe: r, onChange, className }: {
  recipe: Recipe
  onChange: (r: Recipe) => void
  className?: string
}) {
  const camera = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<null | 'saving' | 'drawing'>(null)
  const [broken, setBroken] = useState(false)
  const [ask, setAsk] = useState<null | 'draw' | 'remove'>(null)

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

  async function remove() {
    setBusy('saving')
    try { onChange(await setRecipePhoto(r.id, null)) }
    catch (e) { toast.error(errorText(e)) }
    finally { setBusy(null) }
  }

  const src = !broken ? mediaUrl(r.image_url) : null
  const inputs = <>
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }} />
    <input ref={files} type="file" accept="image/*" hidden onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }} />
  </>
  const overlay = busy && (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-surface/80 px-4 text-center" role="status">
      {busy === 'drawing' && <Sparkles size={22} className="animate-pulse text-honey" aria-hidden />}
      <span className="text-sm font-medium text-ink">{busy === 'drawing' ? 'Emerald is drawing…' : 'Saving…'}</span>
      {busy === 'drawing' && <span className="text-xs text-muted">This takes about a minute</span>}
    </div>
  )
  const frame = 'relative aspect-[4/3] w-full overflow-hidden rounded-panel border lg:w-80'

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
      <div className="absolute right-2 top-2">
        <Menu label="Change photo"
          trigger={<IconButton icon={Pencil} label="Change photo" variant="secondary" size="sm" disabled={!!busy} />}
          items={[
            { label: 'Take a new photo', icon: Camera, onSelect: () => camera.current?.click() },
            { label: 'Choose a photo', icon: ImageIcon, onSelect: () => files.current?.click() },
            { label: r.image_source === 'ai' ? 'Have Emerald draw it again' : 'Have Emerald draw one instead', icon: Sparkles,
              onSelect: () => (r.image_source === 'ai' ? draw() : setAsk('draw')) },
            { separator: true },
            { label: 'Remove photo', icon: Trash2, danger: true, onSelect: () => (r.image_source === 'ai' ? remove() : setAsk('remove')) },
          ]} />
      </div>
      {overlay}
      {inputs}
      {/* A family photo can't be got back once it's gone, so ask first */}
      <ConfirmDialog
        open={ask !== null}
        onClose={() => setAsk(null)}
        onConfirm={() => { const a = ask; setAsk(null); return a === 'draw' ? draw() : remove() }}
        title={ask === 'draw' ? 'Replace your photo with a drawing?' : 'Remove this photo?'}
        description={ask === 'draw'
          ? 'Emerald will draw a picture in its place. Your photo won’t be kept.'
          : 'The photo will be removed from this recipe and won’t be kept.'}
        confirmLabel={ask === 'draw' ? 'Replace it' : 'Remove'}
      />
    </div>
  )
}
