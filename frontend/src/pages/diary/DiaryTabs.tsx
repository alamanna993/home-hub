import { useLocation, useNavigate } from 'react-router-dom'
import { Tabs } from '../../components/ui'

const TABS = [
  { id: '/diary', label: 'Today' },
  { id: '/diary/progress', label: 'Progress' },
  { id: '/diary/weight', label: 'Weight' },
  { id: '/diary/fasting', label: 'Fasting' },
]

/** The diary's own tabs, one per page, so the browser's back button and links just work. */
export default function DiaryTabs() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const path = pathname.replace(/\/+$/, '') || '/diary'
  const value = TABS.find(t => t.id === path)?.id ?? '/diary'
  return <Tabs className="mb-5" label="Food diary" tabs={TABS} value={value} onChange={to => navigate(to)} />
}
