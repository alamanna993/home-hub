import { useState } from 'react'
import { Check, Copy, Download, KeyRound } from 'lucide-react'
import { Button } from './ui'

/** The one-time recovery codes, shown once after setting up two-step sign-in (or making new ones) */
export default function RecoveryCodes({ codes, onDone, doneLabel = "I've saved them" }: { codes: string[]; onDone: () => void; doneLabel?: string }) {
  const [copied, setCopied] = useState(false)
  const text = `HomeHub recovery codes (each works once)\n\n${codes.join('\n')}\n`
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <KeyRound size={22} className="mt-0.5 shrink-0 text-honey" aria-hidden />
        <div>
          <h2 className="font-semibold text-ink">Save your recovery codes</h2>
          <p className="text-ui text-muted">If you lose your phone, one of these signs you in instead of a code. Each works once. They won't be shown again.</p>
        </div>
      </div>
      <ul className="grid grid-cols-2 gap-1.5 rounded-control bg-ink/[0.05] p-3">
        {codes.map(c => <li key={c} className="tnum text-center font-mono text-sm text-ink">{c}</li>)}
      </ul>
      <div className="flex gap-2">
        <Button icon={copied ? Check : Copy} className="flex-1" onClick={() => {
          navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => {})
        }}>{copied ? 'Copied' : 'Copy'}</Button>
        <Button icon={Download} className="flex-1" onClick={() => {
          const a = document.createElement('a')
          a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
          a.download = 'homehub-recovery-codes.txt'; a.click(); URL.revokeObjectURL(a.href)
        }}>Download</Button>
      </div>
      <Button variant="primary" className="w-full" onClick={onDone}>{doneLabel}</Button>
    </div>
  )
}

