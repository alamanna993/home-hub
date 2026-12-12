import { useEffect, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { Input } from '../ui'
import { cn } from '../../lib/utils'

/**
 * Weight is hidden by default. Tapping "Show" reveals every weight on the screen
 * for a few seconds, then they hide again by themselves.
 */
export const REVEAL_SECONDS = 5

let until = 0
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
const emit = () => listeners.forEach(l => l())
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
const isShown = () => Date.now() < until

export function revealWeight() {
  until = Date.now() + REVEAL_SECONDS * 1000
  clearTimeout(timer)
  timer = setTimeout(emit, REVEAL_SECONDS * 1000 + 20)
  emit()
}
export function hideWeight() {
  until = 0
  clearTimeout(timer)
  emit()
}

/** Whether weights are showing right now, and the seconds left before they hide. */
export function useWeightShown() {
  const shown = useSyncExternalStore(subscribe, isShown)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!shown) return
    const t = setInterval(() => tick(n => n + 1), 250)
    return () => clearInterval(t)
  }, [shown])
  const secondsLeft = shown ? Math.max(1, Math.ceil((until - Date.now()) / 1000)) : 0
  return { shown, secondsLeft }
}

const MASK = '•••'

/** A weight such as "182.4 lb". Hidden, it shows dots; tap the dots to show it. */
export function WeightValue({ text, className }: { text: string; className?: string }) {
  const { shown } = useWeightShown()
  if (shown) return <span className={cn('tnum', className)}>{text}</span>
  const unit = text.match(/\s(lb|kg)$/)?.[1]
  return (
    <button type="button" onClick={e => { e.stopPropagation(); revealWeight() }}
      aria-label={`Weight hidden. Show it for ${REVEAL_SECONDS} seconds`} title="Show weight"
      className={cn('inline-flex items-center gap-1 rounded-control text-inherit hover:text-action focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/40', className)}>
      <span aria-hidden className="tracking-widest">{MASK}</span>
      {unit && <span aria-hidden>{unit}</span>}
    </button>
  )
}

/** The Show / Hide button. While showing it counts down to hiding again. */
export function RevealWeightButton({ className }: { className?: string }) {
  const { shown, secondsLeft } = useWeightShown()
  return (
    <button type="button" onClick={shown ? hideWeight : revealWeight}
      aria-label={shown ? 'Hide weight now' : `Show weight for ${REVEAL_SECONDS} seconds`}
      className={cn('inline-flex h-8 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-sm font-medium text-ink hover:bg-ink/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/40', className)}>
      {shown ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
      {shown ? <span className="tnum">Hide · {secondsLeft}s</span> : 'Show weight'}
    </button>
  )
}

/** Blurs a chart of weights while they're hidden, with a button over it to show them. */
export function WeightBlur({ children }: { children: ReactNode }) {
  const { shown } = useWeightShown()
  return (
    <div className="relative">
      <div aria-hidden={!shown} className={cn('transition-[filter] duration-200', !shown && 'pointer-events-none select-none blur-md')}>{children}</div>
      {!shown && (
        <div className="absolute inset-0 flex items-center justify-center">
          <RevealWeightButton className="shadow-sm" />
        </div>
      )}
    </div>
  )
}

/** A weight text box that's blurred while weights are hidden, unless you're typing in it. */
export function WeightInput({ className, ...props }: ComponentProps<typeof Input>) {
  const { shown } = useWeightShown()
  const [focused, setFocused] = useState(false)
  return (
    <Input {...props} className={cn(className, !shown && !focused && props.value ? 'blur-sm' : '')}
      onFocus={e => { setFocused(true); props.onFocus?.(e) }} onBlur={e => { setFocused(false); props.onBlur?.(e) }} />
  )
}
