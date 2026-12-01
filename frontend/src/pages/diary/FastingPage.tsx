import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { CheckCircle2, Pencil, Play, Square, Trash2 } from 'lucide-react'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Field, IconButton, Input, Page, PageHeader, Panel, Skeleton } from '../../components/ui'
import DiaryTabs from './DiaryTabs'
import { errorText } from '../../lib/api'
import { deleteFast, editFast, getFasting, hoursText, startFast, stopFast, toLocalInput, type Fast, type FastingState } from '../../lib/diary'
import { utcDate, cn } from '../../lib/utils'
import { formatTime, getUse24 } from '../../lib/time'

const clock = (iso: string) => {
  const d = utcDate(iso)
  return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${formatTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, getUse24())}`
}

function Ring({ hours, target }: { hours: number; target: number }) {
  const size = 200, stroke = 14, r = (size - stroke) / 2, c = 2 * Math.PI * r
  const done = hours >= target
  return (
    <div className="relative" style={{ width: size, height: size }} role="img"
      aria-label={`${hoursText(hours)} fasted of ${hoursText(target)}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-ink/[0.08]" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(hours / target, 1))}
          className={cn('transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none', done ? 'stroke-emerald' : 'stroke-action')} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="tnum text-3xl font-semibold leading-none text-ink">{hoursText(hours)}</span>
        <span className="mt-1.5 text-xs text-muted">{done ? `goal of ${hoursText(target)} reached` : `of ${hoursText(target)}`}</span>
      </div>
    </div>
  )
}

export default function FastingPage() {
  const [data, setData] = useState<FastingState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [plan, setPlan] = useState('16:8')
  const [custom, setCustom] = useState('')
  const [since, setSince] = useState('')           // "I stopped eating earlier": a local date and time
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(Date.now())
  const [editing, setEditing] = useState<Fast | null>(null)
  const [editStart, setEditStart] = useState('')
  const [gone, setGone] = useState<Fast | null>(null)

  const load = useCallback(() => {
    getFasting().then(d => { setData(d); setPlan(p => (p === '16:8' ? d.plan : p)); setError(null) })
      .catch(e => setError(errorText(e, "Fasting couldn't load")))
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => { const t = setInterval(() => setTick(Date.now()), 20000); return () => clearInterval(t) }, [])

  const active = data?.active ?? null
  // The clock runs on this device between loads; the server's hours are the starting point
  const hours = active ? Math.max(0, (tick - utcDate(active.started_at).getTime()) / 3600000) : 0

  async function start() {
    const body: { plan?: string; hours?: number; started_at?: string } = plan === 'custom' ? { hours: Number(custom) } : { plan }
    if (plan === 'custom' && !(Number(custom) >= 1 && Number(custom) <= 72)) { toast.error('Choose between 1 and 72 hours'); return }
    if (since) body.started_at = new Date(since).toISOString()
    setBusy(true)
    try { await startFast(body); setSince(''); toast.success('Fast started'); load() }
    catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }
  async function stop() {
    setBusy(true)
    try { const f = await stopFast(); toast.success(f.reached ? `Goal reached: ${hoursText(f.hours)}` : `Ended after ${hoursText(f.hours)}`); load() }
    catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }
  async function saveEdit() {
    if (!editing || !editStart) return
    try { await editFast(editing.id, { started_at: new Date(editStart).toISOString() }); setEditing(null); load() }
    catch (e) { toast.error(errorText(e)) }
  }

  const planKeys = data ? Object.keys(data.plans) : []
  const s = data?.summary

  return (
    <Page className="max-w-3xl">
      <PageHeader title="Fasting" description="Time your fasts. Not for everyone: skip it if you are under 18, pregnant, or have a health condition, and check with a doctor first." />
      <DiaryTabs />

      {error && <EmptyState title="Couldn't load" description={error} action={<Button onClick={load}>Try again</Button>} />}
      {!error && !data && <Skeleton className="h-64 w-full" />}

      {data && (
        <div className="space-y-4">
          {active ? (
            <Panel>
              <div className="flex flex-col items-center gap-5 sm:flex-row sm:gap-8">
                <Ring hours={hours} target={active.target_hours} />
                <div className="w-full min-w-0 flex-1 space-y-3 text-center sm:text-left">
                  <p className="text-lg font-semibold text-ink">{active.plan === 'custom' ? `${hoursText(active.target_hours)} fast` : `${active.plan} fast`}</p>
                  <dl className="grid grid-cols-2 gap-3">
                    <div><dt className="text-xs text-muted">Started</dt><dd className="text-sm text-ink">{clock(active.started_at)}</dd></div>
                    <div><dt className="text-xs text-muted">{hours >= active.target_hours ? 'Goal reached' : 'Goal at'}</dt><dd className="text-sm text-ink">{clock(active.goal_at)}</dd></div>
                  </dl>
                  <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
                    <Button variant="primary" icon={Square} loading={busy} onClick={stop}>End fast</Button>
                    <Button icon={Pencil} onClick={() => { setEditing(active); setEditStart(toLocalInput(utcDate(active.started_at))) }}>Change start</Button>
                  </div>
                </div>
              </div>
            </Panel>
          ) : (
            <Panel title="Start a fast" description="Pick a plan. The number before the colon is the hours you fast.">
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Fasting plan">
                {[...planKeys, 'custom'].map(k => (
                  <button key={k} type="button" role="radio" aria-checked={plan === k} onClick={() => setPlan(k)}
                    className={cn('h-10 rounded-control border px-3.5 text-sm font-medium tnum', plan === k ? 'border-action bg-action/[0.1] text-action' : 'border-line bg-surface text-ink hover:border-muted/50')}>
                    {k === 'custom' ? 'Custom' : k === '24:0' ? '24 hours' : k}
                  </button>
                ))}
              </div>
              <div className="mt-4 flex flex-wrap items-end gap-3">
                {plan === 'custom' && <Field label="Hours"><Input inputMode="decimal" value={custom} onChange={e => setCustom(e.target.value)} className="w-28" placeholder="16" /></Field>}
                <Field label="Started eating earlier?" hint="Optional. Set the time of your last bite.">
                  <Input type="datetime-local" value={since} max={toLocalInput(new Date())} onChange={e => setSince(e.target.value)} className="w-60" />
                </Field>
                <Button variant="primary" icon={Play} loading={busy} onClick={start}>Start fasting</Button>
              </div>
            </Panel>
          )}

          <div className="grid grid-cols-3 gap-3">
            {[['Goals reached', `${s!.completed_30d}/${s!.fasts_30d}`, 'last 30 days'], ['Average', s!.fasts_30d ? hoursText(s!.avg_hours_30d) : '—', 'per fast'], ['Longest', s!.longest_hours ? hoursText(s!.longest_hours) : '—', 'so far']].map(([k, v, sub]) => (
              <div key={k} className="rounded-panel border border-line bg-surface p-3.5">
                <p className="text-xs font-medium text-muted">{k}</p><p className="tnum mt-1 text-xl font-semibold text-ink">{v}</p><p className="text-xs text-muted">{sub}</p>
              </div>
            ))}
          </div>

          <Panel title="History" padded={false}>
            {data.history.length === 0 ? <p className="px-4 py-3 text-ui text-muted">Finished fasts show up here.</p> : (
              <ul className="divide-y divide-line">
                {data.history.map(f => (
                  <li key={f.id} className="flex items-center gap-3 px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-ink tnum">{hoursText(f.hours)} <span className="font-normal text-muted">of {hoursText(f.target_hours)}</span></p>
                      <p className="truncate text-ui text-muted">{clock(f.started_at)} → {f.ended_at ? clock(f.ended_at) : ''}</p>
                    </div>
                    {f.reached ? <Badge tone="emerald" icon={CheckCircle2}>Goal reached</Badge> : <Badge>Ended early</Badge>}
                    <IconButton icon={Trash2} label="Delete this fast" size="sm" onClick={() => setGone(f)} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}

      <Dialog open={!!editing} onClose={() => setEditing(null)} title="Change when you started" size="sm"
        footer={<><Button onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" onClick={saveEdit}>Save</Button></>}>
        <Field label="Started"><Input type="datetime-local" value={editStart} max={toLocalInput(new Date())} onChange={e => setEditStart(e.target.value)} /></Field>
      </Dialog>
      <ConfirmDialog open={!!gone} onClose={() => setGone(null)} title="Delete this fast?" confirmLabel="Delete"
        description={gone ? `${hoursText(gone.hours)}, ${clock(gone.started_at)}` : undefined}
        onConfirm={async () => { if (gone) { await deleteFast(gone.id); load() } }} />
    </Page>
  )
}
