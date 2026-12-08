import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Check, Pin, PinOff, Tv } from 'lucide-react'
import { Badge, Button, Field, Input, Page, PageHeader, Panel } from '../components/ui'
import { AdventWreath, Garland, NativityScene } from '../components/ThemeDecor'
import { useAuth } from '../hooks/useAuth'
import { useTheme } from '../hooks/useTheme'
import {
  errorText, getThemeCatalog, putFamilyThemes, putMyTheme, stopThemeTrial, tryThemeOnWall,
  type ThemeCatalog, type ThemeEntry,
} from '../lib/api'
import { cn } from '../lib/utils'

const clock = (iso: string) => new Date(iso.endsWith('Z') ? iso : `${iso}Z`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** A small picture of the kitchen wall in one theme, light or dark. The classes scope the theme's colours to it. */
function WallPreview({ cls, dark, christmas, label }: { cls: string; dark: boolean; christmas: boolean; label: string }) {
  return (
    <div className={cn(dark ? 'dark' : 'light', cls, 'overflow-hidden rounded-control border border-line bg-canvas text-ink')}
      role="img" aria-label={label} style={{ fontSize: 9 }}>
      <div className="relative aspect-[16/9] p-[1em]"
        style={christmas ? { backgroundImage: cls.endsWith('nativity')
          ? 'radial-gradient(ellipse 70% 45% at 50% 0%, rgb(var(--deco-2) / 0.16), transparent 70%)'
          : 'linear-gradient(180deg, rgb(var(--deco-2) / 0.10), transparent 45%)' } : undefined}>
        {christmas && cls.endsWith('traditional') && <Garland className="absolute left-0 right-0 top-0 h-[1em] w-full" />}
        <div className="relative flex items-center gap-[0.6em]">
          {christmas && <AdventWreath lit={2} className="h-[2.6em] w-auto" />}
          <div className="leading-none">
            <div className="font-semibold text-action" style={{ fontSize: '1.5em', fontFamily: '"Source Serif 4", Georgia, serif' }}>
              {christmas ? 'Merry Christmas' : 'HomeHub'}
            </div>
            <div className="mt-[0.3em] text-muted" style={{ fontSize: '0.75em' }}>{christmas ? '17 days until Christmas' : 'Kitchen'}</div>
          </div>
          {christmas && cls.endsWith('nativity') && <NativityScene className="ml-auto h-[3.2em] w-auto" />}
          <div className={cn('text-right font-semibold', !(christmas && cls.endsWith('nativity')) && 'ml-auto')} style={{ fontSize: '1.6em' }}>7:42</div>
        </div>
        {christmas && <div className="theme-ribbon relative mt-[0.6em]" style={{ height: '0.45em' }} />}
        <div className="relative mt-[0.7em] grid grid-cols-3 gap-[0.6em]">
          {[0, 1, 2].map(i => (
            <div key={i} className="space-y-[0.45em] rounded-[0.6em] border border-line bg-surface p-[0.7em]">
              <div className="h-[0.5em] w-1/2 rounded bg-muted/50" />
              <div className="h-[0.5em] w-5/6 rounded bg-ink/70" />
              <div className="h-[0.5em] w-2/3 rounded bg-ink/40" />
              {i === 1 && <div className="h-[1.3em] w-3/5 rounded-full bg-action" />}
              {i !== 1 && <div className="h-[0.5em] w-1/3 rounded bg-honey" />}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', checked ? 'bg-action' : 'bg-ink/20')}>
      <span className={cn('absolute top-1 h-5 w-5 rounded-full bg-surface shadow transition-all', checked ? 'left-6' : 'left-1')} />
    </button>
  )
}

/** Themes: the holiday and season designs. Everyone picks their own; admins set the family's (the wall and shared
 *  screens), try designs on the wall, pin one, and approve drafts. */
export default function Themes() {
  const { isAdmin, kind } = useAuth()
  const { wall, refresh } = useTheme()
  const [cat, setCat] = useState<ThemeCatalog | null>(null)
  const [busy, setBusy] = useState('')
  const [familyName, setFamilyName] = useState('')

  const load = useCallback(() => getThemeCatalog().then(c => { setCat(c); setFamilyName(c.family.family_name || '') }).catch(e => toast.error(errorText(e))), [])
  useEffect(() => { load() }, [load])

  async function run(key: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(key)
    try { await fn(); await load(); refresh(); if (done) toast.success(done) } catch (e) { toast.error(errorText(e)) } finally { setBusy('') }
  }

  if (!cat) return <Page><PageHeader title="Themes" /></Page>
  const fam = cat.family
  const approved = cat.themes.filter(t => t.approved)
  const person = kind !== 'service'
  const sourceText = !wall ? '' : wall.source === 'trial' ? `being tried until ${clock(wall.trial_until || '')}`
    : wall.source === 'pinned' ? 'pinned' : wall.source === 'holiday' ? 'on by date' : 'no theme today'

  return (
    <Page className="max-w-4xl space-y-4">
      <PageHeader title="Themes" description="Holiday designs for the kitchen wall and your own phone. Light or dark stays your choice on each device." />

      <Panel title="On the wall now">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-base text-ink">
            <b>{wall?.id ? `${wall.name} · ${wall.variant_name}` : 'The plain look'}</b>
            {sourceText && <span className="text-muted"> ({sourceText})</span>}
          </p>
          {isAdmin && fam.trial && (
            <Button size="sm" onClick={() => run('stop', stopThemeTrial, 'Back to the usual theme')} loading={busy === 'stop'}>Stop trying</Button>
          )}
          {isAdmin && fam.pinned && (
            <Button size="sm" icon={PinOff} onClick={() => run('unpin', () => putFamilyThemes({ unpin: true }), 'Unpinned. The wall follows the calendar again')}
              loading={busy === 'unpin'}>Unpin</Button>
          )}
        </div>
      </Panel>

      {person && (
        <Panel title="Your theme" description="On your phone and computer when you're signed in. The wall always shows the family's.">
          <div role="radiogroup" aria-label="Your theme" className="grid gap-2 sm:grid-cols-2">
            {[{ choice: 'family', label: 'Same as the family', hint: 'Changes with the holidays' },
              { choice: 'plain', label: 'Plain', hint: 'The everyday look, all year' },
              ...approved.flatMap(t => t.variants.map(v => ({ choice: `${t.id}:${v.id}`, label: `${t.name} · ${v.name}`, hint: 'All year, until you change it' })))]
              .map(o => {
                const on = cat.mine.choice === o.choice
                return (
                  <button key={o.choice} type="button" role="radio" aria-checked={on}
                    onClick={() => run(`mine:${o.choice}`, () => putMyTheme(o.choice))}
                    className={cn('flex min-h-14 items-center gap-3 rounded-control border px-3 py-2 text-left',
                      on ? 'border-action bg-action/[0.07]' : 'border-line hover:bg-ink/[0.03]')}>
                    <span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border', on ? 'border-action bg-action text-action-on' : 'border-muted/60')}>
                      {on && <Check size={13} aria-hidden />}
                    </span>
                    <span><span className="block text-sm font-medium text-ink">{o.label}</span><span className="block text-ui text-muted">{o.hint}</span></span>
                  </button>
                )
              })}
          </div>
        </Panel>
      )}

      {cat.themes.map(t => <ThemeCard key={t.id} t={t} cat={cat} isAdmin={isAdmin} busy={busy} run={run} />)}

      {isAdmin && (
        <Panel title="Family settings">
          <div className="space-y-4">
            <div className="flex items-end gap-2">
              <Field className="flex-1" label="Family name" hint={'For greetings like "Merry Christmas from the Smiths". Leave blank for just "Merry Christmas".'}>
                <Input value={familyName} maxLength={60} placeholder="Smiths" onChange={e => setFamilyName(e.target.value)} />
              </Field>
              <Button onClick={() => run('name', () => putFamilyThemes({ family_name: familyName }), 'Saved')} loading={busy === 'name'}
                disabled={familyName.trim() === (fam.family_name || '')}>Save</Button>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-ink">Motion on the wall</p>
                <p className="text-ui text-muted">Falling snow, drifting stars. Only on the kitchen wall and its screensaver, never on phones.</p>
              </div>
              <Switch label="Motion on the wall" checked={fam.motion} onChange={v => run('motion', () => putFamilyThemes({ motion: v }))} />
            </div>
          </div>
        </Panel>
      )}
    </Page>
  )
}

function ThemeCard({ t, cat, isAdmin, busy, run }: {
  t: ThemeEntry; cat: ThemeCatalog; isAdmin: boolean; busy: string
  run: (key: string, fn: () => Promise<unknown>, done?: string) => void
}) {
  const fam = cat.family
  return (
    <Panel
      title={<span className="flex items-center gap-2">{t.name}
        <Badge tone={t.approved ? 'action' : 'warn'}>{t.approved ? 'Approved' : 'Draft'}</Badge>
        {t.in_window && <Badge tone="emerald">On by date now</Badge>}</span>}
      description={t.when ? `Shows ${t.when}${t.approved ? '' : ' once approved'}` : undefined}
      actions={isAdmin && (
        <Button size="sm" variant="ghost" onClick={() => run(`ap:${t.id}`, () => putFamilyThemes({ approved: { [t.id]: !t.approved } }),
          t.approved ? 'Back to draft: it won\'t come on by date' : 'Approved: it comes on by date')} loading={busy === `ap:${t.id}`}>
          {t.approved ? 'Back to draft' : 'Approve'}
        </Button>
      )}>
      <div className="grid gap-5 md:grid-cols-2">
        {t.variants.map(v => {
          const familyUses = t.family_variant === v.id
          const pinned = fam.pinned?.id === t.id && (fam.pinned.variant || t.family_variant) === v.id
          const trying = fam.trial?.id === t.id && (fam.trial.variant || t.family_variant) === v.id
          return (
            <div key={v.id} className="space-y-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">{v.name}</h3>
                {familyUses && <Badge tone="action">The family's</Badge>}
                {pinned && <Badge tone="warn" icon={Pin}>Pinned</Badge>}
                {trying && <Badge tone="emerald" icon={Tv}>On the wall</Badge>}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <WallPreview cls={v.class} dark={false} christmas={t.id === 'christmas'} label={`${t.name} ${v.name} on the wall, light`} />
                <WallPreview cls={v.class} dark christmas={t.id === 'christmas'} label={`${t.name} ${v.name} on the wall, dark`} />
              </div>
              {isAdmin && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" icon={Tv} loading={busy === `try:${t.id}:${v.id}`}
                    onClick={() => run(`try:${t.id}:${v.id}`, () => tryThemeOnWall(t.id, v.id), 'On the wall for 10 minutes (within a minute)')}>
                    Try on the wall for 10 minutes
                  </Button>
                  {!familyUses && t.variants.length > 1 && (
                    <Button size="sm" loading={busy === `use:${t.id}:${v.id}`}
                      onClick={() => run(`use:${t.id}:${v.id}`, () => putFamilyThemes({ variants: { [t.id]: v.id } }), `The family's ${t.name} is now ${v.name}`)}>
                      Use for the family
                    </Button>
                  )}
                  {t.approved && !pinned && (
                    <Button size="sm" variant="ghost" icon={Pin} loading={busy === `pin:${t.id}:${v.id}`}
                      onClick={() => run(`pin:${t.id}:${v.id}`, () => putFamilyThemes({ pinned: { id: t.id, variant: v.id } }), 'Pinned: it stays on until you unpin it')}>
                      Pin
                    </Button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </Panel>
  )
}
