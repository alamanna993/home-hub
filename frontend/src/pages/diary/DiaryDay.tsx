import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { BookmarkPlus, ChevronLeft, ChevronRight, Copy, Droplets, Minus, MoreHorizontal, Plus, Scale, Settings2, Undo2, Users, X } from 'lucide-react'
import { Badge, Button, Dialog, EmptyState, IconButton, Input, Menu, Page, PageHeader, Panel, Skeleton } from '../../components/ui'
import { CalorieRing, MacroBars } from '../../components/diary/charts'
import FoodSheet from '../../components/diary/FoodSheet'
import WorkoutSheet from '../../components/diary/WorkoutSheet'
import DiaryTabs from './DiaryTabs'
import { WeightValue } from '../../components/diary/HiddenWeight'
import { errorText, mediaUrl } from '../../lib/api'
import {
  addDays, addWater, copyEntries, dayLabel, deleteEntry, deleteWater, getDiaryDay, MEALS, mlToOz, ozToMl, round,
  deleteWorkout, saveMeal, showDistance, showMinutes, showServings, showWater, stepServings, todayYmd, updateEntry, type DaySummary, type FoodEntry, type Meal,
  type WorkoutEntry,
} from '../../lib/diary'
import { cn } from '../../lib/utils'

export default function DiaryDay() {
  const navigate = useNavigate()
  const [day, setDay] = useState(todayYmd())
  const [data, setData] = useState<DaySummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sheet, setSheet] = useState<{ meal: Meal; editing: FoodEntry | null } | null>(null)
  const [workout, setWorkout] = useState<{ editing: WorkoutEntry | null } | null>(null)
  const [customWater, setCustomWater] = useState('')
  const [savingMeal, setSavingMeal] = useState<Meal | null>(null)
  const [mealName, setMealName] = useState('')

  const load = useCallback(() => {
    getDiaryDay(day).then(d => { setData(d); setError(null) })
      .catch(e => setError(errorText(e, "The diary couldn't load")))
  }, [day])
  useEffect(() => { setData(null); load() }, [load])
  useEffect(() => { if (data && !data.has_profile) navigate('/diary/setup', { replace: true }) }, [data, navigate])

  const units = data?.units ?? 'us'
  const waterTarget = data?.target.water ?? 2000
  const lastWater = data?.water[data.water.length - 1]

  async function drink(ml: number) {
    try { await addWater(ml, day); load() } catch (e) { toast.error(errorText(e)) }
  }
  async function undoWater() {
    if (!lastWater) return
    try { await deleteWater(lastWater.id); load() } catch (e) { toast.error(errorText(e)) }
  }
  async function remove(e: FoodEntry) {
    try {
      await deleteEntry(e.id)
      toast.success(e.source === 'plan' ? `Removed ${e.name}. It won't be added back.` : `Removed ${e.name}`)
      load()
    } catch (err) { toast.error(errorText(err)) }
  }
  /** One cheese stick becomes two: the calories and macros scale with it (on the server, from the stored totals) */
  async function setServings(e: FoodEntry, n: number) {
    try {
      const r = await updateEntry(e.id, { servings: n })
      toast.success(`${r.name} ×${showServings(r.servings)} · ${round(r.kcal)} kcal`)
      load()
    } catch (err) { toast.error(errorText(err)) }
  }
  async function removeWorkout(w: WorkoutEntry) {
    try { await deleteWorkout(w.id); toast.success(`Removed ${w.name}`); load() } catch (err) { toast.error(errorText(err)) }
  }
  async function copyFrom(meal: Meal) {
    try {
      const rows = await copyEntries(addDays(day, -1), day, meal)
      toast.success(`Copied ${rows.length} from yesterday`); load()
    } catch (e) { toast.error(errorText(e, "Nothing to copy")) }
  }
  async function saveThisMeal() {
    if (!data || !savingMeal || !mealName.trim()) return
    const items = data.entries.filter(e => e.meal === savingMeal).map(e => ({
      name: e.name, amount: e.amount, kcal: e.kcal, protein: e.protein, carbs: e.carbs, fat: e.fat, fiber: e.fiber, sugar: e.sugar }))
    try { await saveMeal(mealName.trim(), items); toast.success(`Saved "${mealName.trim()}". Find it under My foods when you add food.`); setSavingMeal(null) }
    catch (e) { toast.error(errorText(e, "Couldn't save the meal")) }
  }
  function customDrink() {
    const n = parseFloat(customWater)
    if (!Number.isFinite(n) || n <= 0) return
    drink(Math.round(units === 'us' ? ozToMl(n) : n)); setCustomWater('')
  }

  return (
    <Page className="max-w-3xl">
      <PageHeader title="Food diary" description="Private to you. Nobody else in the family can see it."
        actions={<IconButton icon={Settings2} label="Goals and settings" variant="secondary" onClick={() => navigate('/diary/setup')} />} />
      <DiaryTabs />

      <div className="mb-4 flex items-center justify-between gap-2">
        <IconButton icon={ChevronLeft} label="Previous day" variant="secondary" onClick={() => setDay(addDays(day, -1))} />
        <div className="text-center">
          <p className="text-lg font-semibold text-ink">{dayLabel(day)}</p>
          {day !== todayYmd() && <button type="button" className="text-ui text-action hover:underline" onClick={() => setDay(todayYmd())}>Back to today</button>}
        </div>
        <IconButton icon={ChevronRight} label="Next day" variant="secondary" onClick={() => setDay(addDays(day, 1))} disabled={day >= todayYmd()} />
      </div>

      {error && <EmptyState title="The diary didn't load" description={error} action={<Button onClick={load}>Try again</Button>} />}
      {!error && !data && <div className="space-y-4"><Skeleton className="h-52 w-full" /><Skeleton className="h-40 w-full" /></div>}

      {data && data.has_profile && (
        <div className="space-y-4">
          <Panel>
            <div className="flex flex-col items-center gap-5 sm:flex-row sm:gap-8">
              <CalorieRing eaten={data.net_kcal} target={data.target.kcal} />
              <div className="w-full min-w-0 flex-1 space-y-4">
                <dl className="grid grid-cols-4 text-center sm:text-left">
                  {[['Eaten', round(data.totals.kcal)], ['Burned', round(data.burned_kcal)], ['Net', round(data.net_kcal)],
                    ['Left', data.remaining_kcal == null ? '—' : Math.max(0, data.remaining_kcal)]].map(([k, v]) => (
                    <div key={k as string}><dt className="text-xs text-muted">{k}</dt><dd className="tnum text-xl font-semibold text-ink">{v}</dd></div>
                  ))}
                </dl>
                {data.target.kcal != null && <p className="text-xs text-muted tnum">Goal {data.target.kcal} kcal · net is what you ate minus your workouts</p>}
                <MacroBars totals={data.totals} target={{ carbs: data.target.carbs, protein: data.target.protein, fat: data.target.fat }} />
              </div>
            </div>
          </Panel>

          {MEALS.map(m => {
            const rows = data.entries.filter(e => e.meal === m.id)
            const t = data.meals[m.id]
            return (
              <Panel key={m.id} title={m.label} description={rows.length ? `${round(t.kcal)} kcal` : undefined} padded={false}
                actions={
                  <div className="flex items-center gap-1">
                    <Menu label={`More for ${m.label}`} trigger={<IconButton icon={MoreHorizontal} label={`More for ${m.label}`} size="sm" />}
                      items={[{ label: 'Copy this meal from yesterday', icon: Copy, onSelect: () => copyFrom(m.id) },
                        { label: 'Save this meal to reuse…', icon: BookmarkPlus, disabled: rows.length === 0, onSelect: () => { setMealName(m.label === 'Snacks' ? '' : `My ${m.label.toLowerCase()}`); setSavingMeal(m.id) } }]} />
                    <Button size="sm" icon={Plus} onClick={() => setSheet({ meal: m.id, editing: null })}>Add</Button>
                  </div>}>
                {rows.length === 0 ? (
                  <p className="px-4 py-3 text-ui text-muted">Nothing logged yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {rows.map(e => (
                      <li key={e.id} className="flex items-center gap-3 px-4 py-2.5">
                        {e.photo_url && <img src={mediaUrl(e.photo_url, true)} alt="" className="h-10 w-10 shrink-0 rounded-control object-cover" loading="lazy" />}
                        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSheet({ meal: e.meal, editing: e })}>
                          <p className="line-clamp-2 break-words text-base font-medium leading-snug text-ink lg:truncate lg:text-sm">
                            {e.name}{e.servings !== 1 && <span className="tnum ml-1.5 font-semibold text-action">×{showServings(e.servings)}</span>}
                          </p>
                          <p className="flex min-w-0 items-center gap-1.5 text-ui text-muted tnum">
                            {e.source === 'plan' && <Badge tone="action" icon={Users} className="shrink-0">Family plan</Badge>}
                            <span className="truncate">
                              {[e.amount && e.servings !== 1 ? `${showServings(e.servings)} × ${e.amount}` : e.amount, `C ${round(e.carbs)}`, `P ${round(e.protein)}`, `F ${round(e.fat)}`, e.source === 'photo' || e.source === 'ai' || e.source === 'plan' ? 'estimate' : null].filter(Boolean).join(' · ')}
                            </span>
                          </p>
                        </button>
                        <span className="tnum shrink-0 text-base font-semibold text-ink lg:text-sm lg:font-medium">{round(e.kcal)}</span>
                        <IconButton icon={Plus} size="sm" variant="secondary" className="text-action lg:text-action"
                          label={`Add another ${e.name} (one more serving)`} onClick={() => setServings(e, stepServings(e.servings, 1))} />
                        {e.source === 'plan' && (
                          <IconButton icon={X} size="sm" label={`I didn't have ${e.name}: remove it`} onClick={() => remove(e)} />
                        )}
                        <Menu label={`More for ${e.name}`} trigger={<IconButton icon={MoreHorizontal} label={`More for ${e.name}`} size="sm" />}
                          items={[{ label: 'Change', onSelect: () => setSheet({ meal: e.meal, editing: e }) },
                            { label: 'One more serving', icon: Plus, onSelect: () => setServings(e, stepServings(e.servings, 1)) },
                            { label: 'One fewer serving', icon: Minus, disabled: e.servings <= 0.5, onSelect: () => setServings(e, stepServings(e.servings, -1)) },
                            { separator: true }, { label: 'Remove', danger: true, onSelect: () => remove(e) }]} />
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            )
          })}

          <Panel title="Exercise" description={data.workouts.length ? `${round(data.burned_kcal)} kcal burned` : undefined} padded={false}
            actions={<Button size="sm" icon={Plus} onClick={() => setWorkout({ editing: null })}>Add</Button>}>
            {data.workouts.length === 0 ? (
              <p className="px-4 py-3 text-ui text-muted">No workouts yet. Walks, runs, bike rides, sports and classes all count against what you eat.</p>
            ) : (
              <ul className="divide-y divide-line">
                {data.workouts.map(w => (
                  <li key={w.id} className="flex items-center gap-3 px-4 py-2.5">
                    <span aria-hidden className="w-7 shrink-0 text-center text-xl">{w.emoji}</span>
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setWorkout({ editing: w })}>
                      <p className="truncate font-medium text-ink">{w.name}</p>
                      <p className="truncate text-ui text-muted tnum">
                        {[showMinutes(w.minutes), showDistance(w.distance_km, units), w.intensity && !w.distance_km ? w.intensity : null,
                          w.kcal_edited ? 'your number' : null].filter(Boolean).join(' · ')}
                      </p>
                    </button>
                    <span className="tnum shrink-0 text-sm font-medium text-ink">−{round(w.kcal)}</span>
                    <Menu label={`More for ${w.name}`} trigger={<IconButton icon={MoreHorizontal} label={`More for ${w.name}`} size="sm" />}
                      items={[{ label: 'Change', onSelect: () => setWorkout({ editing: w }) },
                        { separator: true }, { label: 'Remove', danger: true, onSelect: () => removeWorkout(w) }]} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Water" description={`${showWater(data.water_ml, units)} of ${showWater(waterTarget, units)}`}
            actions={lastWater && <Button size="sm" variant="ghost" icon={Undo2} onClick={undoWater}>Undo</Button>}>
            <div className="mb-3 h-3 overflow-hidden rounded-full bg-ink/[0.08]" role="img"
              aria-label={`${showWater(data.water_ml, units)} of ${showWater(waterTarget, units)}`}>
              <div className={cn('h-full rounded-full bg-action transition-[width] duration-500 motion-reduce:transition-none')}
                style={{ width: `${Math.min(100, (data.water_ml / waterTarget) * 100)}%` }} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(units === 'us' ? [8, 16, 24] : [250, 500, 750]).map(v => (
                <Button key={v} size="sm" icon={Droplets} onClick={() => drink(units === 'us' ? Math.round(ozToMl(v)) : v)}>
                  {units === 'us' ? `${v} oz` : `${v} ml`}
                </Button>
              ))}
              <form className="flex items-center gap-1.5" onSubmit={e => { e.preventDefault(); customDrink() }}>
                <input inputMode="decimal" value={customWater} onChange={e => setCustomWater(e.target.value)}
                  aria-label={`Other amount in ${units === 'us' ? 'ounces' : 'millilitres'}`} placeholder={units === 'us' ? 'oz' : 'ml'}
                  className="h-9 w-20 rounded-control border border-line bg-surface px-2.5 text-ui text-ink focus:border-action focus:outline-none focus:ring-2 focus:ring-action/25 lg:h-8" />
                <Button size="sm" type="submit" disabled={!customWater}>Add</Button>
              </form>
            </div>
            {units === 'us' && data.water_ml > 0 && <p className="mt-2 text-xs text-muted tnum">{Math.round(mlToOz(data.water_ml))} oz so far today</p>}
          </Panel>

          <Panel title="Weight" description={data.weight_kg ? undefined : 'Not weighed in today.'}
            actions={<Button size="sm" icon={Scale} onClick={() => navigate('/diary/weight')}>{data.weight_kg ? 'Open' : 'Log weight'}</Button>}>
            {data.weight_kg ? <p className="text-sm text-ink tnum"><WeightValue text={units === 'us' ? `${(data.weight_kg * 2.2046226).toFixed(1)} lb` : `${data.weight_kg} kg`} /> today</p>
              : <p className="text-ui text-muted">A quick weigh-in each morning makes the trend line mean something.</p>}
          </Panel>
        </div>
      )}

      <Dialog open={!!savingMeal} onClose={() => setSavingMeal(null)} title="Save this meal" size="sm"
        description="Log all of it again in one tap from My foods."
        footer={<><Button onClick={() => setSavingMeal(null)}>Cancel</Button><Button variant="primary" disabled={!mealName.trim()} onClick={saveThisMeal}>Save</Button></>}>
        <form onSubmit={ev => { ev.preventDefault(); saveThisMeal() }}>
          <Input data-autofocus value={mealName} onChange={ev => setMealName(ev.target.value)} placeholder="My usual breakfast" maxLength={200} aria-label="Meal name" />
        </form>
      </Dialog>

      <FoodSheet open={!!sheet} onClose={() => setSheet(null)} day={day} meal={sheet?.meal ?? 'snack'} editing={sheet?.editing ?? null} onSaved={load} />
      <WorkoutSheet open={!!workout} onClose={() => setWorkout(null)} day={day} units={units} editing={workout?.editing ?? null} onSaved={load} />
    </Page>
  )
}
