import { forwardRef, ButtonHTMLAttributes } from 'react'
import { Loader2, type LucideIcon } from 'lucide-react'
import { cn } from '../../lib/utils'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  /** Leading icon */
  icon?: LucideIcon
  /** Shows a spinner in place of the icon and disables the button */
  loading?: boolean
}

export const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'bg-action text-action-on hover:bg-action-hover',
  secondary: 'bg-surface text-ink border border-line hover:bg-ink/[0.04] hover:border-muted/40',
  ghost: 'text-ink hover:bg-ink/[0.06]',
  danger: 'bg-danger text-action-on hover:bg-danger-hover',
}

// Phones (below lg) get fingertip-sized buttons and 16 px text; desktops keep the compact sizes
const sizes: Record<ButtonSize, string> = {
  sm: 'h-11 lg:h-8 px-3.5 lg:px-3 text-sm lg:text-ui gap-2 lg:gap-1.5',
  md: 'h-12 lg:h-10 px-4 text-base lg:text-sm gap-2',
}
const iconClass: Record<ButtonSize, string> = { sm: 'h-[18px] w-[18px] lg:h-3.5 lg:w-3.5', md: 'h-5 w-5 lg:h-4 lg:w-4' }

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon: Icon, loading, disabled, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-control font-medium',
        'transition-colors duration-100 select-none disabled:pointer-events-none disabled:opacity-50',
        buttonVariants[variant], sizes[size], className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className={cn('animate-spin', iconClass[size])} aria-hidden /> : Icon && <Icon className={iconClass[size]} aria-hidden />}
      {children}
    </button>
  )
})

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: LucideIcon
  /** Accessible name; also shown as the native tooltip */
  label: string
  variant?: 'ghost' | 'secondary'
  size?: ButtonSize
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, variant = 'ghost', size = 'md', className, type = 'button', title, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={title ?? label}
      className={cn(
        // darker on phones, where faint grey icons are hard to see in a hand
        'inline-flex shrink-0 items-center justify-center rounded-control text-ink/80 lg:text-muted transition-colors duration-100',
        'hover:text-ink disabled:pointer-events-none disabled:opacity-50',
        variant === 'ghost' ? 'hover:bg-ink/[0.06]' : 'border border-line bg-surface hover:bg-ink/[0.04]',
        size === 'sm' ? 'h-11 w-11 lg:h-8 lg:w-8' : 'h-12 w-12 lg:h-10 lg:w-10',
        className,
      )}
      {...rest}
    >
      <Icon className={size === 'sm' ? 'h-5 w-5 lg:h-4 lg:w-4' : 'h-6 w-6 lg:h-[18px] lg:w-[18px]'} aria-hidden />
    </button>
  )
})
