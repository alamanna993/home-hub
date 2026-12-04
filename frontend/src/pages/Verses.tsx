import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { BookMarked, Plus, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  addMemoryVerse, clearMemoryWeek, errorText, getBibleVersions, getMemory, removeMemoryVerse, setMemoryWeek,
  type BibleVersions, type MemoryFamily, type MemoryVerse,
} from '../lib/api'
import MemoryStudy, { gapWords } from '../components/MemoryStudy'
import PersonAvatar from '../components/PersonAvatar'
import { Badge, Button, ConfirmDialog, EmptyState, Field, IconButton, Input, Page, PageHeader, Panel, Select, Skeleton } from '../components/ui'
import { cn } from '../lib/utils'

const daysUntil = (iso: string) => Math.round((new Date(iso + 'T12:00').getTime() - new Date().setHours(12, 0, 0, 0)) / 86_400_000)

/** Memory verses: each person learns at their own pace; verses come back right before they'd be forgotten. */
export default function Verses() {
  const [data, setData] = useState<MemoryFamily | null>(null)
  const [versions, setVersions] = useState<BibleVersions | null>(null)
  const [who, setWho] = useState<number | null>(null)
  const [ref, setRef] = useState('')
  const [version, setVersion] = useState('')
  const [removing, setRemoving] = useState<MemoryVerse | null>(null)
  const [weekRef, setWeekRef] = useState('')
  const [weekFor, setWeekFor] = useState<number[]>([])
  const [editingWeek, setEditingWeek] = useState(false)
  const [later, setLater] = useState<number[]>([])     // "didn't know it" goes to the back of today's queue

  const load = () => getMemory().then(d => {
    setData(d)
    setWho(cur => cur ?? (d.me && d.people.some(p => p.member_id === d.me) ? d.me : d.people.find(p => p.due)?.member_id ?? d.people[0]?.member_id ?? null))
  }).catch(e => toast.error(errorText(e)))
  useEffect(() => { load(); getBibleVersions().then(setVersions).catch(() => {}) }, [])

  const person = data?.people.find(p => p.member_id === who)
  const due = useMemo(() => (person?.verses ?? []).filter(v => v.is_due)
    .sort((a, b) => later.indexOf(a.id) - later.indexOf(b.id)), [person, later])
  const upcoming = useMemo(() => [...(person?.verses ?? [])].sort((a, b) => a.due.localeCompare(b.due)), [person])

  function rated(v: MemoryVerse) {
    setLater(l => [...l.filter(x => x !== v.id), v.id])
    setData(d => d && ({
      ...d,
      people: d.people.map(p => p.member_id !== v.member_id ? p : {
        ...p, verses: p.verses.map(x => (x.id === v.id ? v : x)),
        due: p.verses.filter(x => (x.id === v.id ? v.is_due : x.is_due)).length,
        learned: p.verses.filter(x => (x.id === v.id ? v.learned : x.learned)).length,
      }),
    }))
    if (!v.is_due) toast.success(`${v.reference} comes back ${gapWords(v.interval_days)}`)
  }

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!who || !ref.trim()) return
    try { const v = await addMemoryVerse(who, ref.trim(), version); toast.success(`Added ${v.reference}`); setRef(''); load() }
    catch (err) { toast.error(errorText(err)) }
  }

  async function saveWeek(e: FormEvent) {
    e.preventDefault()
    if (!weekRef.trim()) return
    try {
      const r = await setMemoryWeek(weekRef.trim(), version, weekFor)
      toast.success(r.added_for.length ? `${r.week.reference} is the verse of the week, added for ${r.added_for.join(', ')}` : `${r.week.reference} is the verse of the week`)
      setEditingWeek(false); setWeekRef(''); load()
    } catch (err) { toast.error(errorText(err)) }
  }

  if (!data) return <Page><PageHeader title="Verses" /><Skeleton className="h-64" /></Page>
  if (!data.available) return (
    <Page><PageHeader title="Verses" />
      <Panel padded={false}><EmptyState icon={BookMarked} title="No Bible on this server" description="Memory verses use the offline Bible, which isn't installed here." /></Panel>
    </Page>
  )
  if (!data.people.length) return (
    <Page><PageHeader title="Verses" />
      <Panel padded={false}><EmptyState icon={BookMarked} title="Add your family first" description="Memory verses belong to the people on the Chores page." /></Panel>
    </Page>
  )

  const week = data.week
  return (
    <Page>
      <PageHeader title="Verses" description="Learn verses by heart. Each one comes back right before you'd forget it." />

      <div className="mb-4 flex flex-wrap gap-1.5" role="group" aria-label="Who's practising">
        {data.people.map(p => (
          <button key={p.member_id} type="button" aria-pressed={p.member_id === who} onClick={() => setWho(p.member_id)}
            className={cn('flex h-11 items-center gap-2 rounded-full border pl-1.5 pr-3.5 text-sm',
              p.member_id === who ? 'border-action bg-action/10 font-semibold text-ink' : 'border-line bg-surface text-ink hover:border-muted/50')}>
            <PersonAvatar name={p.name} icon={p.icon ?? undefined} photo={p.photo_url} size={30} />
            {p.name}
            {p.due > 0 && <Badge tone="warn">{p.due}</Badge>}
          </button>
        ))}
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="grid gap-5">
          <Panel title={person ? (due.length ? `${person.name}: ${due.length} to practise` : `${person.name} is all caught up`) : 'Practise'}>
            {due.length > 0 ? (
              <div className="text-base">
                <MemoryStudy verse={due[0]} onRated={rated} />
              </div>
            ) : (
              <p className="text-sm text-muted">
                {upcoming.length
                  ? `Nothing to practise today. Next: ${upcoming[0].reference}, ${gapWords(daysUntil(upcoming[0].due))}.`
                  : 'No verses yet. Add one below to start.'}
              </p>
            )}
          </Panel>

          {person && (
            <Panel padded={false} title={`${person.name}'s verses`}
              actions={person.verses.length ? <span className="text-sm text-muted">{person.learned} learned</span> : undefined}>
              {upcoming.length > 0 && (
                <ul className="divide-y divide-line">
                  {upcoming.map(v => (
                    <li key={v.id} className="group flex items-center gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-ink">{v.reference} <span className="font-normal text-muted">{v.version}</span></p>
                        <p className="truncate text-xs text-muted">{v.text}</p>
                      </div>
                      {v.learned ? <Badge tone="emerald">Learned</Badge> : v.is_due ? <Badge tone="warn">Today</Badge>
                        : <span className="text-xs text-muted">{gapWords(daysUntil(v.due))}</span>}
                      <IconButton icon={Trash2} size="sm" label={`Remove ${v.reference}`} onClick={() => setRemoving(v)} />
                    </li>
                  ))}
                </ul>
              )}
              <form onSubmit={add} className="flex flex-wrap items-end gap-2 border-t border-line px-4 py-3">
                <Field label="Add a verse" className="min-w-[12rem] flex-1">
                  <Input value={ref} onChange={e => setRef(e.target.value)} placeholder="Philippians 4:6-7" maxLength={60} />
                </Field>
                {versions?.available && (
                  <Field label="Version" className="w-36">
                    <Select value={version} onChange={e => setVersion(e.target.value)}>
                      <option value="">Their own</option>
                      {versions.versions.map(v => <option key={v.code} value={v.code}>{v.code}</option>)}
                    </Select>
                  </Field>
                )}
                <Button type="submit" variant="primary" icon={Plus} disabled={!ref.trim()}>Add</Button>
              </form>
            </Panel>
          )}
        </div>

        <div className="grid gap-5">
          <Panel title="Verse of the week" description="Shown on the kitchen wall.">
            {week && !editingWeek ? (
              <div className="space-y-2">
                <p className="font-serif text-lg italic leading-relaxed text-ink">{week.text}</p>
                <p className="text-sm font-semibold text-honey">{week.reference} · {week.version}</p>
                <p className="text-sm text-muted">{week.learning ?? 0} learning it, {week.learned ?? 0} know it by heart</p>
                {data.can_set_week && (
                  <div className="flex gap-2 pt-1">
                    <Button size="sm" onClick={() => { setWeekFor([]); setEditingWeek(true) }}>Change</Button>
                    <Button size="sm" variant="ghost" onClick={async () => { try { await clearMemoryWeek(); load() } catch (e) { toast.error(errorText(e)) } }}>Clear</Button>
                  </div>
                )}
              </div>
            ) : data.can_set_week ? (
              <form onSubmit={saveWeek} className="space-y-3">
                <Field label="Reference">
                  <Input autoFocus={editingWeek} value={weekRef} onChange={e => setWeekRef(e.target.value)} placeholder="Psalm 119:105" maxLength={60} />
                </Field>
                <div>
                  <p className="mb-1.5 text-ui font-medium text-ink">Start learning it</p>
                  <div className="flex flex-wrap gap-1.5">
                    {data.people.map(p => {
                      const on = weekFor.includes(p.member_id)
                      return (
                        <button key={p.member_id} type="button" aria-pressed={on}
                          onClick={() => setWeekFor(f => (on ? f.filter(x => x !== p.member_id) : [...f, p.member_id]))}
                          className={cn('h-10 rounded-full border px-3 text-sm', on ? 'border-transparent bg-action text-action-on' : 'border-line bg-surface text-ink')}>
                          {p.name}
                        </button>
                      )
                    })}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button type="submit" variant="primary" disabled={!weekRef.trim()}>Set the verse of the week</Button>
                  {editingWeek && <Button variant="ghost" onClick={() => setEditingWeek(false)}>Cancel</Button>}
                </div>
              </form>
            ) : <p className="text-sm text-muted">None this week. A grown-up can choose one from their own phone.</p>}
          </Panel>

          <Panel padded={false} title="Family progress">
            <ul className="divide-y divide-line">
              {data.people.map(p => (
                <li key={p.member_id}>
                  <button type="button" onClick={() => setWho(p.member_id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left">
                    <PersonAvatar name={p.name} icon={p.icon ?? undefined} photo={p.photo_url} size={30} />
                    <span className="flex-1 text-sm text-ink">{p.name}</span>
                    <span className="text-sm text-muted">{p.learned} learned{p.due ? ` · ${p.due} today` : ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>

      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} confirmLabel="Remove"
        title={`Remove ${removing?.reference}?`} description="Its progress is removed too."
        onConfirm={async () => { try { await removeMemoryVerse(removing!.id); load() } catch (e) { toast.error(errorText(e)) } }} />
    </Page>
  )
}
