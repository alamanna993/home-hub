import { useState } from 'react'
import toast from 'react-hot-toast'
import { Badge, Button, Panel } from '../ui'
import { errorText } from '../../lib/api'
import { saveDiaryProfile, telegramLinkCode, telegramUnlink, type DiaryProfile } from '../../lib/diary'

/** Tie this person's private Telegram chat with Emerald to their diary, and choose reminders. */
export default function TelegramPanel({ profile }: { profile: DiaryProfile }) {
  const [linked, setLinked] = useState(profile.telegram_linked)
  const [reminders, setReminders] = useState(profile.reminders)
  const [code, setCode] = useState<{ code: string; minutes: number } | null>(null)
  const [busy, setBusy] = useState(false)

  async function getCode() {
    setBusy(true)
    try { setCode(await telegramLinkCode()) } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }
  async function unlink() {
    setBusy(true)
    try { await telegramUnlink(); setLinked(false); setCode(null); toast.success('Unlinked') } catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }
  async function toggle(v: boolean) {
    setReminders(v)
    try { await saveDiaryProfile({ reminders: v }) } catch (e) { setReminders(!v); toast.error(errorText(e)) }
  }

  return (
    <Panel title="Emerald on Telegram" description="Log food by messaging or sending a photo of your plate. Only a chat you link here can reach your diary."
      actions={linked ? <Badge tone="emerald">Linked</Badge> : undefined}>
      {linked ? (
        <div className="space-y-3">
          <p className="text-ui text-muted">Your private chat with Emerald is linked. Try “I had two eggs and toast for breakfast”, or send a meal photo with “log this for lunch”.</p>
          <label className="flex items-center gap-2.5 text-sm text-ink">
            <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--action))]" checked={reminders} onChange={e => toggle(e.target.checked)} />
            Gentle reminders and a Sunday recap, sent only to you
          </label>
          <Button loading={busy} onClick={unlink}>Unlink this chat</Button>
        </div>
      ) : code ? (
        <div className="space-y-2">
          <p className="text-sm text-ink">Open a private chat with Emerald on Telegram and send:</p>
          <p className="tnum rounded-control bg-ink/[0.06] px-3 py-2.5 text-lg font-semibold tracking-wider text-ink">link {code.code}</p>
          <p className="text-ui text-muted">The code works once, for {code.minutes} minutes, and only in a one-to-one chat (not a group). Come back here afterwards and reload.</p>
          <Button onClick={getCode} loading={busy}>New code</Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-ui text-muted">Not linked yet. You'll get a one-time code to send to Emerald from your own Telegram.</p>
          <Button variant="primary" loading={busy} onClick={getCode}>Get a link code</Button>
        </div>
      )}
    </Panel>
  )
}
