import { useNavigate } from 'react-router-dom'
import { ChevronDown, LogOut, Palette, Settings, UserCog } from 'lucide-react'
import { Menu, type MenuEntry } from './ui'
import { useAuth } from '../hooks/useAuth'
import { useAppearanceMenuItems } from './AppearanceToggle'
import { cn } from '../lib/utils'

/** Avatar menu: who's signed in, settings, sign out. `compact` (phones) hides the
 *  name and folds the light/dark picker in, since there's no room for a separate toggle. */
export default function UserMenu({ compact }: { compact?: boolean }) {
  const { username, isAdmin, logout } = useAuth()
  const navigate = useNavigate()
  const themeItems = useAppearanceMenuItems()
  const name = username || 'Account'
  const initials = name.slice(0, 2).toUpperCase()

  const items: MenuEntry[] = [
    { heading: <>Signed in as <span className="text-ink">{name}</span></> },
    ...(compact ? [{ separator: true } as const, { heading: 'Appearance' }, ...themeItems] : []),
    { separator: true },
    { label: 'Your account', icon: UserCog, onSelect: () => navigate('/account') },
    { label: 'Themes', icon: Palette, onSelect: () => navigate('/themes') },
    ...(isAdmin ? [{ label: 'Settings', icon: Settings, onSelect: () => navigate('/settings') }] : []),
    { separator: true },
    { label: 'Sign out', icon: LogOut, onSelect: () => { logout(); navigate('/login', { replace: true }) } },
  ]

  return (
    <Menu
      label="Account"
      items={items}
      trigger={
        <button
          type="button"
          aria-label={`Account: ${name}`}
          className={cn(
            'flex h-11 md:h-10 items-center gap-2 rounded-control text-sm text-ink hover:bg-ink/[0.06]',
            compact ? 'w-11 justify-center' : 'pl-1 pr-2',
          )}
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-action/10 text-xs font-semibold text-action">
            {initials}
          </span>
          {!compact && <>
            <span className="max-w-[8rem] truncate font-medium">{name}</span>
            <ChevronDown size={14} aria-hidden className="text-muted" />
          </>}
        </button>
      }
    />
  )
}
