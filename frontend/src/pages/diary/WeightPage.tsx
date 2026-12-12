import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { Trash2 } from 'lucide-react'
import { Button, ConfirmDialog, EmptyState, Field, IconButton, Input, Page, PageHeader, Panel, Skeleton } from '../../components/ui'
import { LineSeries } from '../../components/diary/charts'
import DiaryTabs from './DiaryTabs'
import { RevealWeightButton, WeightBlur, WeightInput, WeightValue } from '../../components/diary/HiddenWeight'
import { errorText } from '../../lib/api'
import {
  addWeight, deleteWeight, getDiaryProfile, getWeights, parseWeight, parseYmd, showWeight, todayYmd, weightUnit,
  type Units, type WeightRow,
} from '../../lib/diary'

export default function WeightPage() {
  const [rows, setRows] = useState<WeightRow[] | null>(null)
  const [goal, setGoal] = useState<number | null>(null)
  const [units, setUnits] = useState<Units>('us')
  const [value, setValue] = useState('')
  const [day, setDay] = useState(todayYmd())
  const [busy, setBusy] = useState(false)
  const [gone, setGone] = useState<WeightRow | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    getWeights().then(r => { setRows(r.entries); setGoal(r.goal_kg) }).catch(e => setError(errorText(e)))
  }, [])
  useEffect(() => { load(); getDiaryProfile().then(r => r.profile && setUnits(r.profile.units)).catch(() => {}) }, [load])

  async function save() {
    const kg = parseWeight(value, units)
    if (!kg) { toast.error('Type your weight'); return }
    setBusy(true)
    try { await addWeight(kg, day); setValue(''); toast.success('Weight saved'); load() }
    catch (e) { toast.error(errorText(e)) } finally { setBusy(false) }
  }

  const last = rows?.[rows.length - 1]
  const first = rows?.[0]
  const u = weightUnit(units)
  const shown = (kg: number) => Number(showWeight(kg, units))

  return (
    <Page className="max-w-3xl">
      <PageHeader title="Weight" description="Weigh in whenever you like. Logging again on the same day replaces that day." actions={<RevealWeightButton />} />
      <DiaryTabs />

      <Panel title="Log your weight" className="mb-4">
        <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); save() }}>
          <Field label={`Weight (${u})`}><WeightInput inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} className="w-32" /></Field>
          <Field label="Date"><Input type="date" value={day} max={todayYmd()} onChange={e => setDay(e.target.value || todayYmd())} className="w-44" /></Field>
          <Button type="submit" variant="primary" loading={busy}>Save</Button>
        </form>
      </Panel>

      {error && <EmptyState title="Couldn't load" description={error} action={<Button onClick={load}>Try again</Button>} />}
      {!error && !rows && <Skeleton className="h-56 w-full" />}
      {rows && rows.length === 0 && <EmptyState title="No weigh-ins yet" description="Log one above and the trend line starts here." />}

      {rows && rows.length > 0 && last && first && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            {[['Now', `${shown(last.kg)} ${u}`], ['Change', rows.length > 1 ? `${shown(last.kg - first.kg) > 0 ? '+' : ''}${(shown(last.kg) - shown(first.kg)).toFixed(1)} ${u}` : '—'],
              ['Goal', goal ? `${shown(goal)} ${u}` : '—']].map(([k, v]) => (
              <div key={k} className="rounded-panel border border-line bg-surface p-3.5">
                <p className="text-xs font-medium text-muted">{k}</p><p className="tnum mt-1 text-xl font-semibold text-ink">{v === '—' ? v : <WeightValue text={v} />}</p>
              </div>
            ))}
          </div>
          <Panel title="Trend">
            <WeightBlur>
              <LineSeries points={rows.map(r => ({ x: parseYmd(r.day).getTime(), y: shown(r.kg), label: parseYmd(r.day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' }) }))}
                goal={goal ? shown(goal) : null} format={y => `${y} ${u}`} />
            </WeightBlur>
          </Panel>
          <Panel title="History" padded={false}>
            <ul className="divide-y divide-line">
              {[...rows].reverse().slice(0, 60).map(r => (
                <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="flex-1 text-sm text-ink">{parseYmd(r.day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</span>
                  <WeightValue text={`${shown(r.kg)} ${u}`} className="text-sm font-medium text-ink" />
                  <IconButton icon={Trash2} label={`Delete the ${r.day} weigh-in`} size="sm" onClick={() => setGone(r)} />
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      )}

      <ConfirmDialog open={!!gone} onClose={() => setGone(null)} title="Delete this weigh-in?" confirmLabel="Delete"
        description={gone ? <>The weigh-in on {parseYmd(gone.day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}: <WeightValue text={`${shown(gone.kg)} ${u}`} /></> : undefined}
        onConfirm={async () => { if (gone) { await deleteWeight(gone.id); load() } }} />
    </Page>
  )
}
