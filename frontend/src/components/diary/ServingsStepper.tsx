import { Minus, Plus } from 'lucide-react'
import { showServings, stepServings } from '../../lib/diary'
import { cn } from '../../lib/utils'

/** − 2 + : how many servings. Each step scales the calories and macros with it. */
export default function ServingsStepper({ value, onChange, label = 'Servings', className }: {
  value: number; onChange: (n: number) => void; label?: string; className?: string
}) {
  const btn = 'flex h-11 w-11 lg:h-9 lg:w-9 items-center justify-center rounded-control text-ink hover:bg-ink/[0.06] disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-action'
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <span className="text-base font-medium text-ink lg:text-ui">{label}</span>
      <div className="flex items-center rounded-control border border-line" role="group" aria-label={label}>
        <button type="button" className={btn} onClick={() => onChange(stepServings(value, -1))} disabled={value <= 0.5}
          aria-label="One serving less"><Minus className="h-5 w-5 lg:h-4 lg:w-4" aria-hidden /></button>
        <span className="tnum min-w-[2.75rem] text-center text-lg font-semibold text-ink lg:min-w-[2.25rem] lg:text-sm" aria-live="polite">{showServings(value)}</span>
        <button type="button" className={btn} onClick={() => onChange(stepServings(value, 1))} disabled={value >= 50}
          aria-label="One serving more"><Plus className="h-5 w-5 lg:h-4 lg:w-4" aria-hidden /></button>
      </div>
    </div>
  )
}
