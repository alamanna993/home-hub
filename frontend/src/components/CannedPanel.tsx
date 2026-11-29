import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { AlertTriangle, MoreHorizontal } from 'lucide-react'
import { Badge, Button, IconButton, Menu, Panel } from './ui'
import MonthYearInput from './MonthYearInput'
import { errorText, markCanned, updateItem, type Item } from '../lib/api'
import { daysLeftText, monthYearLabel } from '../lib/utils'

const WARN_DAYS = 90      // keep in step with CANNED_WARNING_DAYS on the server
const SOON_DAYS = 30

/** Expired first, then inside the 3-month window (soonest first), then the ones that need a date, then the rest */
function rank(i: Item) {
  const d = i.days_left
  if (d == null) return 2
  if (d < 0) return 0
  return d <= WARN_DAYS ? 1 : 3
}

function status(i: Item) {
  const d = i.days_left
  if (d == null || !i.expiration_date) return null
  const when = monthYearLabel(i.expiration_date)
  if (d < 0) return <Badge tone="danger" icon={AlertTriangle}>Past its date · {when}</Badge>
  if (d <= SOON_DAYS) return <Badge tone="danger">{when} · {daysLeftText(d)}</Badge>
  if (d <= WARN_DAYS) return <Badge tone="warn">{when} · {daysLeftText(d)}</Badge>
  return <span className="text-ui text-muted tnum">{when} · {daysLeftText(d)}</span>
}

/** Canned food: every can with its best-by date (entered as printed, month and year), warned
 *  about 3 months ahead. Also offers to mark items that look like cans. */
export default function CannedPanel({ cans, suggestions, onItem, onReload }: {
  cans: Item[]
  suggestions: Item[]
  /** One item changed (a date saved): update it in place without re-sorting the list under the person's hands */
  onItem: (item: Item) => void
  /** Items were marked or unmarked: reload both lists */
  onReload: () => void
}) {
  const [order, setOrder] = useState<number[]>([])
  const [editing, setEditing] = useState<number | null>(null)
  const [saving, setSaving] = useState<number | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [marking, setMarking] = useState(false)

  // Sort when the set of cans changes, not on every date saved
  const idsKey = cans.map(c => c.id).join(',')
  useEffect(() => {
    setOrder([...cans].sort((a, b) =>
      rank(a) - rank(b) || (a.days_left ?? 0) - (b.days_left ?? 0) || a.name.localeCompare(b.name)).map(c => c.id))
  }, [idsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const suggestKey = suggestions.map(s => s.id).join(',')
  useEffect(() => { setPicked(new Set(suggestions.map(s => s.id))) }, [suggestKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => new Map(cans.map(c => [c.id, c])), [cans])
  const rows = order.map(id => byId.get(id)).filter((c): c is Item => !!c)
  const needDate = cans.filter(c => c.days_left == null).length
  const soon = cans.filter(c => c.days_left != null && c.days_left <= WARN_DAYS).length

  async function saveDate(item: Item, iso: string | null) {
    setSaving(item.id)
    try {
      onItem(await updateItem(item.id, { expiration_date: iso } as Partial<Item>))
      // Changing a date takes two picks (month, then year), each saved as it's made, so the row
      // stays open until "Done". A can that had no date closes once its date is complete.
      if (item.days_left == null) setEditing(null)
    } catch (e) { toast.error(errorText(e, "Couldn't save the date")) }
    finally { setSaving(null) }
  }

  async function mark(ids: number[], canned: boolean) {
    setMarking(true)
    try {
      await markCanned(ids, canned)
      toast.success(canned ? `Marked ${ids.length} as canned` : 'No longer marked as canned')
      onReload()
    } catch (e) { toast.error(errorText(e)) }
    finally { setMarking(false) }
  }

  const summary = [
    `${cans.length} can${cans.length === 1 ? '' : 's'}`,
    soon ? `${soon} within 3 months` : null,
    needDate ? `${needDate} need a date` : null,
  ].filter(Boolean).join(' · ')

  return (
    <Panel title="Canned food"
      description={cans.length ? `${summary}. You're warned 3 months before the date.` : 'Cans and jars, warned about 3 months before their date.'}>
      {suggestions.length > 0 && (
        <div className="mb-4 rounded-control border border-honey/40 bg-honey/[0.07] p-3">
          <p className="text-sm font-medium text-ink">
            {suggestions.length} item{suggestions.length === 1 ? '' : 's'} look like cans. Mark them as canned?
          </p>
          <ul className="mt-2 max-h-56 space-y-0.5 overflow-y-auto">
            {suggestions.map(s => (
              <li key={s.id}>
                <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm text-ink">
                  <input type="checkbox" className="h-4 w-4 shrink-0 accent-[rgb(var(--action))]" checked={picked.has(s.id)}
                    onChange={() => setPicked(p => { const n = new Set(p); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n })} />
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                  <span className="hidden shrink-0 text-xs text-muted sm:inline">{s.location?.name}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" loading={marking} disabled={picked.size === 0}
              onClick={() => mark([...picked], true)}>Mark {picked.size} as canned</Button>
            <span className="text-xs text-muted">Uncheck any that aren't cans.</span>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        suggestions.length === 0 && <p className="text-sm text-muted">No canned food yet. Tick &ldquo;Canned or jarred&rdquo; when you add or edit a food item, or tell Emerald &ldquo;the black beans are canned&rdquo;.</p>
      ) : (
        <ul className="-mx-1 divide-y divide-line">
          {rows.map(i => {
            const hasDate = i.days_left != null
            const editingThis = editing === i.id
            return (
              <li key={i.id} className="flex flex-col gap-2 px-1 py-3 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-ink">{i.name}</p>
                  <p className="truncate text-ui text-muted">
                    {[i.location?.name, i.quantity != null && i.quantity !== 1 ? `${i.quantity}${i.unit ? ` ${i.unit}` : ''}` : null].filter(Boolean).join(' · ') || 'No location'}
                  </p>
                </div>
                <div className="flex items-center gap-2 sm:justify-end">
                  {hasDate && !editingThis ? status(i) : (
                    <MonthYearInput value={i.expiration_date} disabled={saving === i.id}
                      className="w-full sm:w-64" onChange={iso => saveDate(i, iso)} />
                  )}
                  {editingThis && <Button size="sm" variant="primary" onClick={() => setEditing(null)}>Done</Button>}
                  <Menu label={`More for ${i.name}`}
                    trigger={<IconButton icon={MoreHorizontal} label={`More for ${i.name}`} size="sm" />}
                    items={[
                      { label: hasDate ? 'Change the date' : 'Add the date', onSelect: () => setEditing(i.id) },
                      ...(hasDate ? [{ label: 'Clear the date', onSelect: () => saveDate(i, null) }] : []),
                      { separator: true as const },
                      { label: 'Not canned', onSelect: () => mark([i.id], false) },
                    ]} />
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}
