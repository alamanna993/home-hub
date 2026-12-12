import { useEffect, useMemo, useState } from 'react'
import { Flame, Target, Trophy, UtensilsCrossed } from 'lucide-react'
import { Button, EmptyState, Page, PageHeader, Panel, Skeleton, Tabs } from '../../components/ui'
import { BarSeries, LineSeries, MACROS } from '../../components/diary/charts'
import { WeightBlur, WeightValue } from '../../components/diary/HiddenWeight'
import DiaryTabs from './DiaryTabs'
import { errorText } from '../../lib/api'
import { getDiaryProfile, getDiaryStats, parseYmd, round, showWater, showWeight, weightUnit, type Stats, type StatsRange, type Units } from '../../lib/diary'

const RANGES: { id: StatsRange; label: string }[] = [
  { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'year', label: 'Year' }, { id: 'all', label: 'All time' },
]
const DESC: Record<StatsRange, string> = {
  week: 'The last 7 days', month: 'The last 30 days', year: 'The last 12 months, averaged per day you logged', all: 'Everything you have logged, by month',
}

function Tile({ icon: Icon, label, value, sub }: { icon: typeof Flame; label: string; value: string | number; sub?: string }) {
  return (
    <div className="rounded-panel border border-line bg-surface p-3.5">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted"><Icon size={14} aria-hidden />{label}</p>
      <p className="tnum mt-1 text-2xl font-semibold text-ink">{value}</p>
      {sub && <p className="text-xs text-muted">{sub}</p>}
    </div>
  )
}

export default function Progress() {
  const [range, setRange] = useState<StatsRange>('week')
  const [stats, setStats] = useState<Stats | null>(null)
  const [units, setUnits] = useState<Units>('us')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { getDiaryProfile().then(r => r.profile && setUnits(r.profile.units)).catch(() => {}) }, [])
  const load = () => {
    setStats(null); setError(null)
    getDiaryStats(range).then(setStats).catch(e => setError(errorText(e, "Your progress couldn't load")))
  }
  useEffect(load, [range]) // eslint-disable-line react-hooks/exhaustive-deps

  const labelFor = (key: string, i: number) => {
    const d = parseYmd(key)
    if (stats?.bucket === 'month') return d.toLocaleDateString(undefined, { month: 'short', ...(range === 'all' && (d.getMonth() === 0 || i === 0) ? { year: '2-digit' } : {}) })
    if (range === 'week') return d.toLocaleDateString(undefined, { weekday: 'short' })
    return String(d.getDate())
  }
  const kcal = useMemo(() => stats?.buckets.map(b => ({ key: b.key, value: b.kcal, label: parseYmd(b.key).toLocaleDateString(undefined, stats.bucket === 'month' ? { month: 'long', year: 'numeric' } : { month: 'short', day: 'numeric' }), logged: b.logged })) ?? [], [stats])
  const water = useMemo(() => stats?.buckets.map(b => ({ key: b.key, value: b.water_ml, label: parseYmd(b.key).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), logged: b.water_ml > 0 })) ?? [], [stats])
  const burned = useMemo(() => stats?.buckets.map(b => ({ key: b.key, value: b.burned, label: parseYmd(b.key).toLocaleDateString(undefined, stats.bucket === 'month' ? { month: 'long', year: 'numeric' } : { month: 'short', day: 'numeric' }), logged: b.burned > 0 })) ?? [], [stats])
  const s = stats?.summary
  const empty = !!stats && s!.days_logged === 0

  return (
    <Page className="max-w-3xl">
      <PageHeader title="Progress" description={DESC[range]} />
      <DiaryTabs />
      <Tabs className="mb-5" label="Time range" tabs={RANGES} value={range} onChange={setRange} />

      {error && <EmptyState title="Couldn't load" description={error} action={<Button onClick={load}>Try again</Button>} />}
      {!error && !stats && <div className="space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-56 w-full" /></div>}

      {stats && s && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile icon={Flame} label="Avg calories" value={s.days_logged ? round(s.average.kcal) : '—'} sub={stats.target.kcal ? `goal ${stats.target.kcal}` : 'per day logged'} />
            <Tile icon={UtensilsCrossed} label="Days logged" value={`${s.days_logged}/${s.days_in_range}`} />
            <Tile icon={Target} label="On target" value={s.days_logged ? s.days_on_target : "—"} sub={s.days_logged ? "days within your goal, after workouts" : undefined} />
            <Tile icon={Trophy} label="Streak" value={`${stats.streak.current} day${stats.streak.current === 1 ? '' : 's'}`} sub={`best ${stats.streak.best}`} />
          </div>

          {empty ? (
            <Panel><p className="text-sm text-muted">Nothing logged in this period yet. Log a meal on the Today tab and it shows up here.</p></Panel>
          ) : (
            <>
              <Panel title="Calories" description={stats.bucket === 'month' ? 'Average per day logged, by month' : 'Per day'}>
                <BarSeries data={kcal} target={stats.target.kcal} unit=" kcal" labelFor={labelFor} className="pt-5" />
                {s.highest && s.lowest && s.days_logged > 1 && (
                  <p className="mt-3 text-ui text-muted tnum">
                    Highest day {round(s.highest.kcal)} kcal · lowest day {round(s.lowest.kcal)} kcal
                  </p>
                )}
              </Panel>

              <Panel title="Carbs, protein and fat" description="Share of your calories, on average">
                <div className="flex h-4 overflow-hidden rounded-full bg-ink/[0.08]" role="img"
                  aria-label={MACROS.map(m => `${m.label} ${s.split_pct[m.id]}%`).join(', ')}>
                  {MACROS.map(m => <div key={m.id} className={m.bar} style={{ width: `${s.split_pct[m.id]}%` }} />)}
                </div>
                <ul className="mt-3 grid grid-cols-3 gap-3">
                  {MACROS.map(m => (
                    <li key={m.id}>
                      <p className="flex items-center gap-1.5 text-xs font-medium text-muted"><span className={`h-2.5 w-2.5 rounded-full ${m.dot}`} aria-hidden />{m.label}</p>
                      <p className="tnum text-lg font-semibold text-ink">{s.split_pct[m.id]}%</p>
                      <p className="tnum text-ui text-muted">{round(s.average[m.id])} g a day{stats.target[m.id] ? ` · goal ${stats.target[m.id]}` : ''}</p>
                    </li>
                  ))}
                </ul>
              </Panel>
            </>
          )}

          {s.active_days > 0 && (
            <Panel title="Exercise"
              description={`${round(s.burned_total)} kcal burned over ${s.active_days} active day${s.active_days === 1 ? '' : 's'} · ${round(s.avg_burned)} kcal on an active day`}>
              <BarSeries data={burned} unit=" kcal" tone="bg-honey" labelFor={labelFor} className="pt-5" />
              {s.days_logged > 0 && (
                <p className="mt-3 text-ui text-muted tnum">
                  Net on average {round(s.avg_net)} kcal a day logged (eaten {round(s.average.kcal)} minus workouts)
                  {stats.target.kcal ? ` · goal ${stats.target.kcal}` : ''}
                </p>
              )}
            </Panel>
          )}

          {s.avg_water_ml > 0 && (
            <Panel title="Water" description={`${showWater(s.avg_water_ml, units)} a day on average${stats.target.water ? ` · goal ${showWater(stats.target.water, units)}` : ''}`}>
              <BarSeries data={water} target={stats.target.water} targetLabel={`goal ${showWater(stats.target.water, units)}`} tone="bg-action/70" labelFor={labelFor} className="pt-5" />
            </Panel>
          )}

          {stats.weight.points.length > 0 && (
            <Panel title="Weight" description={stats.weight.change != null
              ? (stats.weight.change === 0 ? 'No change in this period'
                : <>{stats.weight.change > 0 ? 'Up' : 'Down'} <WeightValue text={`${showWeight(Math.abs(stats.weight.change), units)} ${weightUnit(units)}`} /> in this period</>)
              : 'One weigh-in so far'}>
              <WeightBlur><LineSeries points={stats.weight.points.map(p => ({ x: parseYmd(p.day).getTime(), y: Number(showWeight(p.kg, units)), label: parseYmd(p.day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) }))}
                goal={stats.goal_weight_kg ? Number(showWeight(stats.goal_weight_kg, units)) : null}
                format={y => `${y} ${weightUnit(units)}`} /></WeightBlur>
            </Panel>
          )}
        </div>
      )}
    </Page>
  )
}
