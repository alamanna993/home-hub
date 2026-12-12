import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { Button, Field, Input, Page, PageHeader, Panel, Select, Skeleton } from '../../components/ui'
import { errorText } from '../../lib/api'
import TelegramPanel from '../../components/diary/TelegramPanel'
import AssistantPanel from '../../components/diary/AssistantPanel'
import FamilyMealsPanel from '../../components/diary/FamilyMealsPanel'
import { WeightInput } from '../../components/diary/HiddenWeight'
import {
  cmToFtIn, ftInToCm, getDiaryProfile, mlToOz, ozToMl, parseWeight, saveDiaryProfile, showWeight, suggestTargets, weightUnit,
  type Activity, type DiaryProfile, type Goal, type Suggestion, type Units,
} from '../../lib/diary'
import { cn } from '../../lib/utils'

const ACTIVITIES: { id: Activity; label: string }[] = [
  { id: 'sedentary', label: 'Mostly sitting (desk job, little exercise)' },
  { id: 'light', label: 'Lightly active (walks, 1–3 workouts a week)' },
  { id: 'moderate', label: 'Moderately active (3–5 workouts a week)' },
  { id: 'active', label: 'Very active (hard exercise most days)' },
  { id: 'very', label: 'Extremely active (physical job plus training)' },
]
const GOALS: { id: Goal; label: string; sub: string }[] = [
  { id: 'lose', label: 'Lose weight', sub: 'Eat a little less than you burn' },
  { id: 'maintain', label: 'Stay where I am', sub: 'Eat what you burn' },
  { id: 'gain', label: 'Gain weight', sub: 'Eat a little more than you burn' },
]
const PACES = [0.25, 0.5, 0.75]

/** First-run setup and later edits: about you, your goal, and the daily numbers that come from them. */
export default function DiarySetup() {
  const navigate = useNavigate()
  const [loaded, setLoaded] = useState(false)
  const [existing, setExisting] = useState<DiaryProfile | null>(null)
  const [units, setUnits] = useState<Units>('us')
  const [sex, setSex] = useState('')
  const [year, setYear] = useState('')
  const [cm, setCm] = useState('')
  const [ft, setFt] = useState(''); const [inch, setInch] = useState('')
  const [weight, setWeight] = useState('')
  const [weightTouched, setWeightTouched] = useState(false)
  const [activity, setActivity] = useState<Activity>('light')
  const [goal, setGoal] = useState<Goal>('maintain')
  const [goalWeight, setGoalWeight] = useState('')
  const [pace, setPace] = useState(0.5)
  const [t, setT] = useState({ kcal: '', protein: '', carbs: '', fat: '', water: '' })
  const [touched, setTouched] = useState(false)    // true = "I'll set my own"; false = worked out from the answers
  const savedKcal = useRef<number | null>(null)     // an existing plan that matches the suggestion stays on "work them out"
  const [sug, setSug] = useState<Suggestion | null>(null)
  const [sugError, setSugError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    getDiaryProfile().then(({ profile: p, latest_weight_kg }) => {
      if (p) {
        setExisting(p); setUnits(p.units); setSex(p.sex ?? ''); setYear(p.birth_year ? String(p.birth_year) : '')
        setActivity(p.activity); setGoal(p.goal); setPace(p.pace_kg_week)
        if (p.height_cm) { setCm(String(Math.round(p.height_cm))); const f = cmToFtIn(p.height_cm); setFt(String(f.ft)); setInch(String(f.inch)) }
        if (latest_weight_kg) setWeight(showWeight(latest_weight_kg, p.units))
        if (p.goal_weight_kg) setGoalWeight(showWeight(p.goal_weight_kg, p.units))
        setT({ kcal: String(p.kcal_target ?? ''), protein: String(p.protein_g ?? ''), carbs: String(p.carbs_g ?? ''), fat: String(p.fat_g ?? ''),
          water: String(p.units === 'us' ? Math.round(mlToOz(p.water_ml)) : p.water_ml) })
        setTouched(true); savedKcal.current = p.kcal_target
      }
      setLoaded(true)
    }).catch(e => { toast.error(errorText(e)); setLoaded(true) })
  }, [])

  const heightCm = units === 'us' ? (ft || inch ? ftInToCm(Number(ft) || 0, Number(inch) || 0) : null) : (cm ? Number(cm) : null)
  const weightKg = parseWeight(weight, units)
  const birthYear = year.length === 4 ? Number(year) : null
  const age = birthYear ? new Date().getFullYear() - birthYear : null
  const young = age != null && age < 18
  const ready = !!(sex && birthYear && heightCm && weightKg && age != null && age >= 2 && age <= 120)

  // The numbers update as you go; one request a moment after the last keystroke
  useEffect(() => {
    if (!ready) { setSug(null); return }
    const id = setTimeout(() => {
      suggestTargets({ sex, birth_year: birthYear, height_cm: heightCm, weight_kg: weightKg, activity, goal, pace_kg_week: pace })
        .then(s => {
          setSug(s); setSugError('')
          if (savedKcal.current != null) { if (savedKcal.current === s.kcal_target) setTouched(false); savedKcal.current = null }
          if (!touched) setT({ kcal: String(s.kcal_target), protein: String(s.protein_g), carbs: String(s.carbs_g), fat: String(s.fat_g),
            water: String(units === 'us' ? Math.round(mlToOz(s.water_ml)) : s.water_ml) })
        }).catch(e => { setSug(null); setSugError(errorText(e)) })
    }, 300)
    return () => clearTimeout(id)
  }, [ready, sex, birthYear, heightCm, weightKg, activity, goal, pace, units]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (young && goal !== 'maintain') setGoal('maintain') }, [young, goal])
  const fromSug = (s: Suggestion) => ({ kcal: String(s.kcal_target), protein: String(s.protein_g), carbs: String(s.carbs_g), fat: String(s.fat_g),
    water: String(units === 'us' ? Math.round(mlToOz(s.water_ml)) : s.water_ml) })
  function chooseOwn(own: boolean) {
    setTouched(own)
    if (own && sug && !t.kcal) setT(fromSug(sug))   // start your own numbers from the suggestion
  }
  function changeUnits(u: Units) {
    if (u === units) return
    if (weightKg) setWeight(showWeight(weightKg, u))
    const gw = parseWeight(goalWeight, units); if (gw) setGoalWeight(showWeight(gw, u))
    if (heightCm) { setCm(String(Math.round(heightCm))); const f = cmToFtIn(heightCm); setFt(String(f.ft)); setInch(String(f.inch)) }
    const w = Number(t.water)
    if (w) setT(p => ({ ...p, water: String(u === 'us' ? Math.round(mlToOz(w)) : Math.round(ozToMl(w))) }))
    setUnits(u)
  }
  const num = (s: string) => (s.trim() === '' ? undefined : Number(s))
  const setTarget = (k: keyof typeof t) => (e: { target: { value: string } }) => { setTouched(true); setT(p => ({ ...p, [k]: e.target.value })) }
  const macroKcal = useMemo(() => Math.round((Number(t.protein) || 0) * 4 + (Number(t.carbs) || 0) * 4 + (Number(t.fat) || 0) * 9), [t])

  async function save() {
    if (!ready) { toast.error('Fill in your sex, birth year, height and weight first'); return }
    if (!touched && !sug) { toast.error('Your numbers are still being worked out. Try again in a moment.'); return }
    const v = touched ? t : fromSug(sug!)
    if (Number(v.kcal) && Number(v.kcal) < 1200) { toast.error("A daily calorie goal under 1200 isn't safe to plan for"); return }
    const waterMl = !touched ? sug!.water_ml : num(v.water) == null ? undefined : Math.round(units === 'us' ? ozToMl(Number(v.water)) : Number(v.water))
    const gw = goal === 'maintain' ? undefined : parseWeight(goalWeight, units) ?? undefined
    setBusy(true)
    try {
      await saveDiaryProfile({
        units, sex: sex as DiaryProfile['sex'], birth_year: birthYear!, height_cm: heightCm!, activity, goal, pace_kg_week: pace,
        goal_weight_kg: gw, kcal_target: num(v.kcal), protein_g: num(v.protein), carbs_g: num(v.carbs), fat_g: num(v.fat), water_ml: waterMl,
        ...(weightTouched || !existing ? { weight_kg: weightKg! } : {}),
      })
      toast.success(existing ? 'Saved' : "You're set up")
      navigate('/diary')
    } catch (e) { toast.error(errorText(e, "Couldn't save")) } finally { setBusy(false) }
  }

  if (!loaded) return <Page className="max-w-2xl"><Skeleton className="h-64 w-full" /></Page>
  const wu = weightUnit(units)

  return (
    <Page className="max-w-2xl">
      <PageHeader title={existing ? 'Goals and settings' : 'Set up your food diary'}
        description="This stays private to you. We use it only to work out your daily numbers."
        breadcrumb={existing ? [{ label: 'Food diary', to: '/diary' }] : undefined} />

      <div className="space-y-4">
        <Panel title="About you">
          <div className="space-y-4">
            <div role="radiogroup" aria-label="Units" className="flex gap-1 rounded-control bg-surface p-1 ring-1 ring-line sm:w-64">
              {(['us', 'metric'] as Units[]).map(u => (
                <button key={u} type="button" role="radio" aria-checked={units === u} onClick={() => changeUnits(u)}
                  className={cn('h-10 flex-1 rounded-[8px] text-sm font-medium', units === u ? 'bg-action text-action-on' : 'text-muted')}>
                  {u === 'us' ? 'lb · ft · oz' : 'kg · cm · ml'}
                </button>
              ))}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Sex" hint="Used in the calorie formula">
                <Select value={sex} onChange={e => setSex(e.target.value)}>
                  <option value="">Choose…</option><option value="female">Female</option><option value="male">Male</option><option value="other">Prefer not to say</option>
                </Select>
              </Field>
              <Field label="Birth year"><Input inputMode="numeric" maxLength={4} value={year} onChange={e => setYear(e.target.value.replace(/\D/g, ''))} placeholder="1990" /></Field>
              {units === 'us' ? (
                <Field label="Height">
                  <div className="flex gap-2">
                    <Input inputMode="numeric" value={ft} onChange={e => setFt(e.target.value.replace(/\D/g, ''))} aria-label="Feet" placeholder="ft" />
                    <Input inputMode="numeric" value={inch} onChange={e => setInch(e.target.value.replace(/\D/g, ''))} aria-label="Inches" placeholder="in" />
                  </div>
                </Field>
              ) : (
                <Field label="Height (cm)"><Input inputMode="numeric" value={cm} onChange={e => setCm(e.target.value.replace(/\D/g, ''))} placeholder="175" /></Field>
              )}
              <Field label={`Weight (${wu})`}><WeightInput inputMode="decimal" value={weight} onChange={e => { setWeight(e.target.value); setWeightTouched(true) }} /></Field>
            </div>
            <Field label="How active are you?">
              <Select value={activity} onChange={e => setActivity(e.target.value as Activity)}>
                {ACTIVITIES.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
              </Select>
            </Field>
          </div>
        </Panel>

        <Panel title="Your goal" description={young ? 'Under 18, the plan is to stay healthy and grow, so only "stay where I am" is offered.' : undefined}>
          <div role="radiogroup" aria-label="Goal" className="grid gap-2 sm:grid-cols-3">
            {GOALS.map(g => (
              <button key={g.id} type="button" role="radio" aria-checked={goal === g.id} disabled={young && g.id !== 'maintain'} onClick={() => setGoal(g.id)}
                className={cn('flex items-center gap-3 rounded-control border-2 p-3 text-left disabled:opacity-40', goal === g.id ? 'border-action bg-action/[0.15]' : 'border-line bg-surface')}>
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink">{g.label}</span><span className="block text-xs text-muted">{g.sub}</span></span>
                {goal === g.id && <CheckCircle2 size={20} aria-hidden className="shrink-0 text-action" />}
              </button>
            ))}
          </div>
          {goal !== 'maintain' && (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label={`Goal weight (${wu})`}><WeightInput inputMode="decimal" value={goalWeight} onChange={e => setGoalWeight(e.target.value)} /></Field>
              <Field label="How fast?" hint="Slow and steady is easier to keep up">
                <Select value={pace} onChange={e => setPace(Number(e.target.value))}>
                  {PACES.map(p => <option key={p} value={p}>{p === 0.25 ? 'Slow' : p === 0.5 ? 'Steady' : 'Faster'} · about {units === 'us' ? `${p * 2} lb` : `${p} kg`} a week</option>)}
                </Select>
              </Field>
            </div>
          )}
        </Panel>

        <Panel title="Your daily numbers"
          description="Calories, carbs, protein, fat and water for each day. You don't need to know them: HomeHub works them out from your age, height, weight, activity and goal.">
          <div role="radiogroup" aria-label="Daily numbers" className="mb-4 grid gap-2 sm:grid-cols-2">
            {([[false, 'Work them out for me', 'Recommended'], [true, "I'll set my own", 'If a doctor or coach gave you numbers']] as const).map(([own, label, sub]) => (
              <button key={label} type="button" role="radio" aria-checked={touched === own} onClick={() => chooseOwn(own)}
                className={cn('flex items-center gap-3 rounded-control border-2 p-3 text-left', touched === own ? 'border-action bg-action/[0.15]' : 'border-line bg-surface')}>
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink">{label}</span><span className="block text-xs text-muted">{sub}</span></span>
                {touched === own && <CheckCircle2 size={20} aria-hidden className="shrink-0 text-action" />}
              </button>
            ))}
          </div>
          {sugError && <p className="mb-3 text-ui text-danger">{sugError}</p>}
          {sug?.floored && <p className="mb-3 text-ui text-warn">The plan was raised to 1200 kcal, the lowest we plan for.</p>}
          {!touched ? (
            sug ? (
              <div>
                <p className="mb-3 text-ui text-muted">You burn about <span className="tnum font-medium text-ink">{sug.maintenance_kcal}</span> kcal a day{goal === 'lose' ? ', so your plan is a little under that' : goal === 'gain' ? ', so your plan is a little over that' : ''}.</p>
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {[['Calories', `${sug.kcal_target}`, 'kcal'], ['Carbs', `${sug.carbs_g}`, 'g'], ['Protein', `${sug.protein_g}`, 'g'], ['Fat', `${sug.fat_g}`, 'g'],
                    ['Water', units === 'us' ? `${Math.round(mlToOz(sug.water_ml))}` : `${sug.water_ml}`, units === 'us' ? 'oz' : 'ml']].map(([k, v, u]) => (
                    <div key={k} className={cn('rounded-control bg-ink/[0.05] p-2.5', k === 'Calories' && 'col-span-2 sm:col-span-1')}>
                      <dt className="text-xs text-muted">{k}</dt><dd className="tnum text-lg font-semibold text-ink">{v} <span className="text-xs font-normal text-muted">{u}</span></dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 text-xs text-muted">These update as you change the answers above.</p>
              </div>
            ) : <p className="text-ui text-muted">Fill in sex, birth year, height and weight above, and your numbers appear here.</p>
          ) : (<>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Calories a day" error={Number(t.kcal) && Number(t.kcal) < 1200 ? 'Not below 1200' : undefined}>
              <Input inputMode="numeric" value={t.kcal} onChange={setTarget('kcal')} />
            </Field>
            <Field label={`Water a day (${units === 'us' ? 'oz' : 'ml'})`}><Input inputMode="numeric" value={t.water} onChange={setTarget('water')} /></Field>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-3">
            <Field label="Carbs (g)"><Input inputMode="numeric" value={t.carbs} onChange={setTarget('carbs')} /></Field>
            <Field label="Protein (g)"><Input inputMode="numeric" value={t.protein} onChange={setTarget('protein')} /></Field>
            <Field label="Fat (g)"><Input inputMode="numeric" value={t.fat} onChange={setTarget('fat')} /></Field>
          </div>
          {macroKcal > 0 && <p className="mt-2 text-xs text-muted tnum">Those add up to {macroKcal} kcal.</p>}
          </>)}
        </Panel>

        {existing && <FamilyMealsPanel profile={existing} />}
        {existing && <TelegramPanel profile={existing} />}
        {existing && <AssistantPanel />}

        <p className="text-xs text-muted">These are estimates for general guidance, not medical advice. If you have a health condition, or want to change your eating a lot, check with a doctor first.</p>
        <div className="flex justify-end gap-2">
          {existing && <Button onClick={() => navigate('/diary')}>Cancel</Button>}
          <Button variant="primary" loading={busy} disabled={!ready} onClick={save}>{existing ? 'Save' : 'Start my diary'}</Button>
        </div>
      </div>
    </Page>
  )
}
