import { Page, PageHeader } from '../components/ui'
import { DevicesPanel, NamePanel, PasswordPanel, TwoFactorPanel } from '../components/AccountPanels'
import { useAuth } from '../hooks/useAuth'
import MyCalendars from '../components/MyCalendars'

/** Everyone's own sign-in settings: password, two-step sign-in and recovery codes, the linked Cloudflare email, and
 *  their signed-in devices. (Admins manage other people's logins in Settings.) */
export default function Account() {
  const { username, kind } = useAuth()
  return (
    <Page className="max-w-3xl space-y-4">
      <PageHeader title="Your account" description={username ? `Signed in as ${username}` : undefined} />
      <NamePanel />
      {kind !== 'service' && <MyCalendars />}
      <TwoFactorPanel />
      <PasswordPanel />
      <DevicesPanel />
    </Page>
  )
}
