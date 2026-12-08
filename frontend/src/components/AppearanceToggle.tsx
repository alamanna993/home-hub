import { Monitor, Moon, Sun } from 'lucide-react'
import { IconButton, Menu, type MenuEntry } from './ui'
import { useAppearance, type AppearancePref } from '../hooks/useAppearance'

const OPTIONS: { pref: AppearancePref; label: string; icon: typeof Sun }[] = [
  { pref: 'system', label: 'Match device', icon: Monitor },
  { pref: 'light', label: 'Light', icon: Sun },
  { pref: 'dark', label: 'Dark', icon: Moon },
]

/** Radio items for the light/dark picker, reused by the user menu on phones */
export function useAppearanceMenuItems(): MenuEntry[] {
  const { pref, setPref } = useAppearance()
  return OPTIONS.map(o => ({ label: o.label, icon: o.icon, checked: pref === o.pref, onSelect: () => setPref(o.pref) }))
}

export default function AppearanceToggle() {
  const { pref, resolved } = useAppearance()
  const items = useAppearanceMenuItems()
  const Icon = pref === 'system' ? Monitor : resolved === 'dark' ? Moon : Sun
  return (
    <Menu
      label="Appearance"
      items={[{ heading: 'Appearance' }, ...items]}
      trigger={<IconButton icon={Icon} label={`Appearance: ${OPTIONS.find(o => o.pref === pref)!.label}`} />}
    />
  )
}
