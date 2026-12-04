import { useEffect, type ReactNode } from 'react'
import { X } from 'lucide-react'

/** A big sheet over the wall (inside the scaled stage, so it's sized for across-the-room reading). */
export function WallSheet({ title, head, actions, wide, onClose, children }: {
  title: string; head?: ReactNode; actions?: ReactNode; wide?: boolean; onClose: () => void; children: ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="wall-ov" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`wall-sheet${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="wall-sheet-head">
          {head}
          <h2>{title}</h2>
          {actions && <div className="wall-sheet-actions">{actions}</div>}
          <button type="button" className={`wall-x${actions ? ' after' : ''}`} onClick={onClose} aria-label="Close"><X aria-hidden /></button>
        </div>
        {children}
      </div>
    </div>
  )
}
