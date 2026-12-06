import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Button, Panel } from '../ui'
import { errorText } from '../../lib/api'
import { listAssistants, removeAssistant, telegramLinkCode, type AssistantLink } from '../../lib/diary'

/** Let this person's own assistant (John, Honey) log food, workouts, weight and water to their diary. */
export default function AssistantPanel() {
  const [links, setLinks] = useState<AssistantLink[]>([])
  const [code, setCode] = useState<{ code: string; minutes: number } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = () => listAssistants().then(setLinks).catch(() => {})
  useEffect(() => { load() }, [])

  async function getCode() {
    setBusy(true)
    try { setCode(await telegramLinkCode()) } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }
  async function remove(l: AssistantLink) {
    setBusy(true)
    try { await removeAssistant(l.id); toast.success(`${l.assistant} can't use your diary anymore`); load() }
    catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }
  const when = (iso: string | null) => iso ? new Date(iso + 'Z').toLocaleDateString() : 'not yet'

  return (
    <Panel title="Your assistant" description="Let your own assistant (John, Honey) log what you eat, your workouts, weight and water when you tell it. Only an assistant you link here can reach your diary.">
      <div className="space-y-3">
        {links.map(l => (
          <div key={l.id} className="flex items-center justify-between gap-3 rounded-control bg-ink/[0.04] px-3 py-2">
            <div className="text-sm text-ink">{l.assistant}<span className="ml-2 text-ui text-muted">linked {when(l.created_at)}, last used {when(l.last_used_at)}</span></div>
            <Button loading={busy} onClick={() => remove(l)}>Remove</Button>
          </div>
        ))}
        {code ? (
          <div className="space-y-2">
            <p className="text-sm text-ink">Tell your assistant (by text or voice):</p>
            <p className="tnum rounded-control bg-ink/[0.06] px-3 py-2.5 text-lg font-semibold tracking-wider text-ink">link my diary {code.code}</p>
            <p className="text-ui text-muted">The code works once, for {code.minutes} minutes. Reload this page afterwards to see it here.</p>
            <Button onClick={getCode} loading={busy}>New code</Button>
          </div>
        ) : (
          <Button variant={links.length ? undefined : 'primary'} loading={busy} onClick={getCode}>
            {links.length ? 'Link another assistant' : 'Get a code for your assistant'}
          </Button>
        )}
      </div>
    </Panel>
  )
}
