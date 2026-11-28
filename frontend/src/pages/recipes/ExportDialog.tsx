import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Download } from 'lucide-react'
import { Button, Dialog, Field, Input } from '../../components/ui'
import { downloadCookbookPdf, errorText, type Recipe } from '../../lib/api'
import { cn } from '../../lib/utils'

type Scope = 'all' | 'favorites' | 'shown'

/** Make a cookbook PDF: every recipe, the favorites, or what the current search shows. */
export default function ExportDialog({ open, onClose, all, shown, filtered }: {
  open: boolean; onClose: () => void
  all: Recipe[]
  /** The recipes the search / tag filter currently shows */
  shown: Recipe[]
  filtered: boolean
}) {
  const favorites = all.filter(r => r.favorite)
  const [scope, setScope] = useState<Scope>('all')
  const [title, setTitle] = useState('Our Family Cookbook')
  const [photos, setPhotos] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => { if (open) setScope(filtered ? 'shown' : 'all') }, [open, filtered])

  const options: { id: Scope; label: string; count: number; hidden?: boolean }[] = [
    { id: 'all', label: 'Every recipe', count: all.length },
    { id: 'favorites', label: 'Favorites', count: favorites.length, hidden: favorites.length === 0 },
    { id: 'shown', label: 'The ones shown now', count: shown.length, hidden: !filtered },
  ]
  const chosen = scope === 'favorites' ? favorites : scope === 'shown' ? shown : all

  async function download() {
    if (!chosen.length) return
    setBusy(true)
    try {
      await downloadCookbookPdf({ ids: scope === 'all' ? undefined : chosen.map(r => r.id), title: title.trim() || 'Our Family Cookbook', photos })
      onClose()
    } catch (e) { toast.error(errorText(e, "Couldn't make the cookbook")) }
    finally { setBusy(false) }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Export a cookbook"
      description="A PDF with a cover, a contents page and one recipe per page, ready to print, keep or send."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={Download} loading={busy} disabled={!chosen.length} onClick={download}>
          {busy ? 'Making the PDF…' : `Download ${chosen.length} recipe${chosen.length === 1 ? '' : 's'}`}
        </Button>
      </>}
    >
      <div className="space-y-5">
        <fieldset>
          <legend className="mb-2 text-ui font-medium text-ink">Which recipes</legend>
          <div className="space-y-2">
            {options.filter(o => !o.hidden).map(o => (
              <label key={o.id} className={cn(
                'flex min-h-12 cursor-pointer items-center gap-3 rounded-control border px-3',
                scope === o.id ? 'border-action bg-action/[0.06]' : 'border-line',
              )}>
                <input type="radio" name="export-scope" checked={scope === o.id} onChange={() => setScope(o.id)}
                  className="h-5 w-5 accent-[rgb(var(--action))]" />
                <span className="flex-1 text-sm text-ink">{o.label}</span>
                <span className="text-ui text-muted tnum">{o.count}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Cookbook title">
          <Input value={title} onChange={e => setTitle(e.target.value)} maxLength={120} />
        </Field>
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <input type="checkbox" checked={photos} onChange={e => setPhotos(e.target.checked)} className="h-5 w-5 accent-[rgb(var(--action))]" />
          <span className="text-sm text-ink">Include photos <span className="text-muted">(turn off for a smaller file or to save ink)</span></span>
        </label>
      </div>
    </Dialog>
  )
}
