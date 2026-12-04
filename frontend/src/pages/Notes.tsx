import { useEffect, useState } from 'react'
import { PencilLine, RotateCcw, StickyNote, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { deleteNote, errorText, getRecentNotes, noteAgain, postNote, type FamilyNote, type NoteStroke } from '../lib/api'
import NoteBoard, { NotePreview, PAPER, noteAge } from '../components/NoteBoard'
import { Button, ConfirmDialog, EmptyState, IconButton, Page, PageHeader, Panel, Skeleton } from '../components/ui'

/** The family note board: the note on the kitchen wall, a board to draw a new one, and the last few notes. */
export default function Notes() {
  const [notes, setNotes] = useState<FamilyNote[] | null>(null)
  const [drawing, setDrawing] = useState<null | 'new' | 'add'>(null)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState<FamilyNote | null>(null)

  const load = () => getRecentNotes().then(setNotes).catch(e => { toast.error(errorText(e)); setNotes([]) })
  useEffect(() => { load() }, [])
  const current = notes?.[0]

  async function save(strokes: NoteStroke[]) {
    setSaving(true)
    try { await postNote(strokes); toast.success("It's up on the kitchen wall"); setDrawing(null); load() }
    catch (e) { toast.error(errorText(e)) } finally { setSaving(false) }
  }

  if (!notes) return <Page><PageHeader title="Notes" /><Skeleton className="aspect-video w-full" /></Page>
  return (
    <Page>
      <PageHeader title="Notes" description="Draw a note for the family. The newest one shows on the kitchen wall."
        actions={!drawing ? <Button variant="primary" icon={PencilLine} onClick={() => setDrawing('new')}>New note</Button> : undefined} />

      {drawing ? (
        <Panel title={drawing === 'add' ? 'Add to the note' : 'New note'}
          actions={<Button size="sm" variant="ghost" onClick={() => setDrawing(null)}>Cancel</Button>}>
          <div className="text-base">
            <NoteBoard initial={drawing === 'add' && current ? current.strokes : []} onSave={save} saving={saving} />
          </div>
        </Panel>
      ) : current ? (
        <Panel padded={false} title="On the wall now"
          description={[current.created_by && `From ${current.created_by}`, noteAge(current.created_at)].filter(Boolean).join(' · ')}
          actions={<Button size="sm" icon={PencilLine} onClick={() => setDrawing('add')}>Add to it</Button>}>
          <div className="p-3" style={{ background: PAPER }}>
            <NotePreview strokes={current.strokes} className="aspect-video w-full" />
          </div>
        </Panel>
      ) : (
        <Panel padded={false}>
          <EmptyState icon={StickyNote} title="No note yet" description="Draw a note with your finger. It shows on the kitchen wall as a yellow slip."
            action={<Button variant="primary" icon={PencilLine} onClick={() => setDrawing('new')}>New note</Button>} />
        </Panel>
      )}

      {notes.length > 1 && !drawing && (
        <Panel className="mt-5" padded={false} title="Earlier notes">
          <ul className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3">
            {notes.slice(1).map(n => (
              <li key={n.id} className="overflow-hidden rounded-control border border-line">
                <div style={{ background: PAPER }}><NotePreview strokes={n.strokes} className="aspect-video w-full" /></div>
                <div className="flex items-center gap-1 px-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate text-xs text-muted">{[n.created_by, noteAge(n.created_at)].filter(Boolean).join(' · ')}</span>
                  <IconButton icon={RotateCcw} size="sm" label="Put this note back up"
                    onClick={async () => { try { await noteAgain(n.id); toast.success('Back on the wall'); load() } catch (e) { toast.error(errorText(e)) } }} />
                  <IconButton icon={Trash2} size="sm" label="Delete this note" onClick={() => setRemoving(n)} />
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} confirmLabel="Delete"
        title="Delete this note?" description="It can't be put back after this."
        onConfirm={async () => { try { await deleteNote(removing!.id); load() } catch (e) { toast.error(errorText(e)) } }} />
    </Page>
  )
}
