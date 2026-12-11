import {
  AlertTriangle, Apple, BookMarked, Pill, BookOpen, StickyNote, CalendarDays, ClipboardList, MapPin, Package, Refrigerator, ShoppingCart, Sun, Tag, Tv, UserRound, Users, UtensilsCrossed,
  type LucideIcon,
} from 'lucide-react'

export interface NavItem { to: string; label: string; icon: LucideIcon }
export interface NavGroup { id: string; label?: string; items: NavItem[] }

/** Home (the household) and Plan are the two groups with a switcher at the top of each page on phones */
export const KITCHEN: NavItem[] = [
  { to: '/shopping', label: 'Shopping', icon: ShoppingCart },
  { to: '/inventory', label: 'Inventory', icon: Package },
  { to: '/recipes', label: 'Recipes', icon: BookOpen },
  { to: '/leftovers', label: 'Leftovers', icon: Refrigerator },
  { to: '/notes', label: 'Notes', icon: StickyNote },
]
export const PLAN: NavItem[] = [
  { to: '/calendar', label: 'Calendar', icon: CalendarDays },
  { to: '/meals', label: 'Meals', icon: UtensilsCrossed },
  { to: '/chores', label: 'Chores', icon: ClipboardList },
  { to: '/verses', label: 'Verses', icon: BookMarked },
]
/** Private to each person; reached from the sidebar, and from More on phones */
export const DIARY: NavItem[] = [
  { to: '/diary', label: 'Food diary', icon: Apple },
  { to: '/meds', label: 'Vitamins & meds', icon: Pill },
]
export const HOUSEHOLD: NavItem[] = [
  { to: '/locations', label: 'Locations', icon: MapPin },
  { to: '/categories', label: 'Categories', icon: Tag },
  { to: '/alerts', label: 'Alerts', icon: AlertTriangle },
]

/** The family's page: the home page of a shared (service) login, and one tap from Me for everyone else */
export const FAMILY_ITEM: NavItem = { to: '/family', label: 'Family today', icon: Users }

/** The sidebar. A person starts at Me (their own space); a shared screen starts at the family page and has no diary. */
export function navGroups(kind: 'person' | 'service'): NavGroup[] {
  return kind === 'service' ? [
    { id: 'today', items: [{ to: '/', label: 'Today', icon: Sun }] },
    { id: 'kitchen', label: 'Home', items: KITCHEN },
    { id: 'plan', label: 'Plan', items: PLAN },
    { id: 'household', label: 'Household', items: HOUSEHOLD },
  ] : [
    { id: 'today', items: [{ to: '/', label: 'Me', icon: UserRound }, FAMILY_ITEM] },
    { id: 'kitchen', label: 'Home', items: KITCHEN },
    { id: 'plan', label: 'Plan', items: PLAN },
    { id: 'diary', label: 'Personal', items: DIARY },
    { id: 'household', label: 'Household', items: HOUSEHOLD },
  ]
}
export const NAV_GROUPS: NavGroup[] = navGroups('person')

export const DISPLAY_ITEM: NavItem = { to: '/display', label: 'Kitchen display', icon: Tv }

export type TabId = 'today' | 'kitchen' | 'plan' | 'diary' | 'more'

const root = (pathname: string) => '/' + (pathname.split('/')[1] ?? '')
const inGroup = (items: NavItem[], pathname: string) => items.some(i => i.to === root(pathname))

/** Which bottom tab a path belongs to */
export function tabFor(pathname: string): TabId {
  if (pathname === '/') return 'today'
  if (inGroup(KITCHEN, pathname)) return 'kitchen'
  if (inGroup(PLAN, pathname)) return 'plan'
  if (inGroup(DIARY, pathname)) return 'diary'
  return 'more'
}

/** The switcher items for the group a path is in (none for other pages) */
export function siblingsFor(pathname: string): NavItem[] | null {
  if (inGroup(KITCHEN, pathname)) return KITCHEN
  if (inGroup(PLAN, pathname)) return PLAN
  return null
}

const EXTRA: Record<string, string> = { '/chat': 'Emerald', '/settings': 'Settings', '/more': 'More', '/account': 'Your account', '/themes': 'Themes' }

/** Breadcrumb for the current path: the nav group (if any) and the page name */
export function crumbsFor(pathname: string, kind: 'person' | 'service' = 'person'): { group?: string; label: string } {
  if (pathname === '/') return { label: kind === 'service' ? 'Today' : 'Me' }
  const r = root(pathname)
  for (const g of NAV_GROUPS) {
    const hit = g.items.find(i => i.to === r)
    if (hit) return { group: g.label, label: hit.label }
  }
  return { label: EXTRA[r] ?? 'HomeHub' }
}
