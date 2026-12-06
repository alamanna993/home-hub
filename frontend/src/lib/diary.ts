import api from './api'

// ---- types ---------------------------------------------------------------
export type Meal = 'breakfast' | 'lunch' | 'dinner' | 'snack'
export const MEALS: { id: Meal; label: string }[] = [
  { id: 'breakfast', label: 'Breakfast' }, { id: 'lunch', label: 'Lunch' },
  { id: 'dinner', label: 'Dinner' }, { id: 'snack', label: 'Snacks' },
]

export type Units = 'metric' | 'us'
export type Goal = 'lose' | 'maintain' | 'gain'
export type Activity = 'sedentary' | 'light' | 'moderate' | 'active' | 'very'

export interface DiaryProfile {
  units: Units; sex: 'male' | 'female' | 'other' | null; birth_year: number | null; age: number | null
  height_cm: number | null; weight_kg: number | null; activity: Activity; goal: Goal
  goal_weight_kg: number | null; pace_kg_week: number
  kcal_target: number | null; protein_g: number | null; carbs_g: number | null; fat_g: number | null
  water_ml: number; fasting_plan: string | null; reminders: boolean; chat_name: string | null
  telegram_linked: boolean; family_meals: boolean
}
export type ProfileInput = Partial<Omit<DiaryProfile, 'age' | 'telegram_linked'>>
export interface Suggestion {
  goal: Goal; age: number; maintenance_kcal: number; kcal_target: number
  protein_g: number; carbs_g: number; fat_g: number; water_ml: number; floored: boolean
}
export interface Targets { kcal: number | null; protein: number | null; carbs: number | null; fat: number | null; water: number }
export interface Totals { kcal: number; protein: number; carbs: number; fat: number; fiber: number; sugar: number }

export interface FoodEntry {
  id: number; day: string; meal: Meal; name: string; amount: string | null
  /** how many of `amount`; kcal and the macros are the totals */
  servings: number
  kcal: number; protein: number; carbs: number; fat: number
  fiber: number | null; sugar: number | null
  source: 'manual' | 'photo' | 'ai' | 'search' | 'barcode' | 'saved' | 'plan'; photo_url: string | null
  meal_plan_id?: number | null   // source 'plan': one serving of the family's planned meal
}
export type EntryInput = Pick<FoodEntry, 'day' | 'meal' | 'name'> &
  Partial<Pick<FoodEntry, 'amount' | 'servings' | 'kcal' | 'protein' | 'carbs' | 'fat' | 'fiber' | 'sugar' | 'source' | 'photo_url'>>

export interface DaySummary {
  day: string; entries: FoodEntry[]; totals: Totals; meals: Record<Meal, Totals>
  workouts: WorkoutEntry[]; burned_kcal: number; net_kcal: number   // net = eaten - burned
  target: Targets; remaining_kcal: number | null
  water_ml: number; water: { id: number; ml: number }[]
  weight_kg: number | null; has_profile: boolean; units: Units
}

export interface Bucket {
  key: string; label: string; logged: boolean
  kcal: number; protein: number; carbs: number; fat: number; water_ml: number; days_logged: number
  burned: number; net: number
}
export type StatsRange = 'week' | 'month' | 'year' | 'all'
export interface Stats {
  range: StatsRange; bucket: 'day' | 'month'; start: string; end: string
  buckets: Bucket[]; target: Targets
  summary: {
    days_in_range: number; days_logged: number
    total: Omit<Totals, 'fiber' | 'sugar'>; average: Omit<Totals, 'fiber' | 'sugar'>
    split_pct: { protein: number; carbs: number; fat: number }
    days_on_target: number; avg_water_ml: number
    burned_total: number; active_days: number; avg_burned: number; avg_net: number
    highest: { day: string; kcal: number } | null; lowest: { day: string; kcal: number } | null
  }
  weight: { points: { day: string; kg: number }[]; first: number | null; last: number | null; change: number | null }
  streak: { current: number; best: number }
  goal_weight_kg: number | null
}
export interface WeightRow { id: number; day: string; kg: number }

// ---- calls ---------------------------------------------------------------
export const getDiaryProfile = () =>
  api.get<{ profile: DiaryProfile | null; latest_weight_kg: number | null }>('/diary/profile').then(r => r.data)
export const suggestTargets = (body: Record<string, unknown>) =>
  api.post<Suggestion>('/diary/profile/suggest', body).then(r => r.data)
export const saveDiaryProfile = (body: ProfileInput) =>
  api.put<{ profile: DiaryProfile; latest_weight_kg: number | null }>('/diary/profile', body).then(r => r.data)
export const getDiaryDay = (day: string) => api.get<DaySummary>('/diary/day', { params: { day } }).then(r => r.data)
export const addEntries = (entries: EntryInput[]) => api.post<FoodEntry[]>('/diary/entries', { entries }).then(r => r.data)
export const updateEntry = (id: number, body: Partial<EntryInput>) =>
  api.patch<FoodEntry>(`/diary/entries/${id}`, body).then(r => r.data)
export const deleteEntry = (id: number) => api.delete(`/diary/entries/${id}`)
export const copyEntries = (from_day: string, to_day: string, meal?: Meal) =>
  api.post<FoodEntry[]>('/diary/entries/copy', { from_day, to_day, meal }).then(r => r.data)
export const addWater = (ml: number, day?: string) => api.post<{ id: number }>('/diary/water', { ml, day }).then(r => r.data)
export const deleteWater = (id: number) => api.delete(`/diary/water/${id}`)
export const getWeights = () => api.get<{ entries: WeightRow[]; goal_kg: number | null }>('/diary/weight').then(r => r.data)
export const addWeight = (kg: number, day?: string) => api.post<WeightRow>('/diary/weight', { kg, day }).then(r => r.data)
export const deleteWeight = (id: number) => api.delete(`/diary/weight/${id}`)
export const getDiaryStats = (range: StatsRange) => api.get<Stats>('/diary/stats', { params: { range } }).then(r => r.data)

// ---- fast logging ----------------------------------------------------------
export interface Estimate {
  is_food: boolean; note: string; photo_url: string | null
  foods: { name: string; amount: string; kcal: number; protein: number; carbs: number; fat: number
    fiber: number | null; sugar: number | null; confidence: 'high' | 'medium' | 'low' }[]
}
export interface FoodHit {
  code: string | null; name: string; brand: string; serving_g: number | null; serving_label: string | null
  per100: { kcal: number; protein: number; carbs: number; fat: number; fiber: number; sugar: number }
}
export interface SavedFood {
  id: number; name: string; amount: string | null; kcal: number; protein: number; carbs: number; fat: number
  fiber: number | null; sugar: number | null; barcode: string | null
}
export type FoodBits = Pick<SavedFood, 'name' | 'amount' | 'kcal' | 'protein' | 'carbs' | 'fat' | 'fiber' | 'sugar'>
export interface SavedMeal { id: number; name: string; items: FoodBits[]; kcal: number }

export const analyzeMeal = (text: string, photo?: Blob | null) => {
  const form = new FormData()
  form.append('text', text)
  if (photo) form.append('file', photo, 'meal.jpg')
  return api.post<Estimate>('/diary/analyze', form, { timeout: 200000 }).then(r => r.data)
}
export const searchFoods = (q: string) => api.get<{ results: FoodHit[] }>('/diary/foods/search', { params: { q } }).then(r => r.data.results)
export const lookupBarcode = (code: string) => api.get<FoodHit>(`/diary/foods/barcode/${code}`).then(r => r.data)
export const getSavedFoods = () => api.get<SavedFood[]>('/diary/foods/saved').then(r => r.data)
export const saveFood = (f: Partial<FoodBits> & { name: string; barcode?: string | null }) => api.post<SavedFood>('/diary/foods/saved', f).then(r => r.data)
export const deleteSavedFood = (id: number) => api.delete(`/diary/foods/saved/${id}`)
export const getRecentFoods = () => api.get<FoodBits[]>('/diary/foods/recent').then(r => r.data)
export const getSavedMeals = () => api.get<SavedMeal[]>('/diary/meals/saved').then(r => r.data)
export const saveMeal = (name: string, items: FoodBits[]) => api.post<SavedMeal>('/diary/meals/saved', { name, items }).then(r => r.data)
export const deleteSavedMeal = (id: number) => api.delete(`/diary/meals/saved/${id}`)

/** A hit from the food database scaled to an amount: grams, or a number of servings */
export function scaleHit(h: FoodHit, qty: number, by: 'serving' | 'g'): FoodBits & { amount: string } {
  const grams = by === 'serving' ? qty * (h.serving_g ?? 100) : qty
  const k = grams / 100
  const r1 = (n: number) => Math.round(n * 10) / 10
  const label = by === 'serving' && h.serving_g
    ? `${qty === 1 ? '1 serving' : `${qty} servings`} (${Math.round(grams)} g)` : `${Math.round(grams)} g`
  return { name: h.brand ? `${h.name} (${h.brand})` : h.name, amount: label, kcal: Math.round(h.per100.kcal * k),
    protein: r1(h.per100.protein * k), carbs: r1(h.per100.carbs * k), fat: r1(h.per100.fat * k),
    fiber: r1(h.per100.fiber * k), sugar: r1(h.per100.sugar * k) }
}

// ---- fasting ---------------------------------------------------------------
export interface Fast {
  id: number; started_at: string; ended_at: string | null; plan: string | null
  target_hours: number; hours: number; reached: boolean; goal_at: string
}
export interface FastingState {
  now: string; plan: string; plans: Record<string, number>; active: Fast | null; history: Fast[]
  summary: { completed_30d: number; fasts_30d: number; avg_hours_30d: number; longest_hours: number }
}
export const telegramLinkCode = () => api.post<{ code: string; minutes: number }>('/diary/telegram/link-code').then(r => r.data)
export const telegramUnlink = () => api.delete('/diary/telegram')
export interface AssistantLink { id: number; assistant: string; created_at: string | null; last_used_at: string | null }
export const listAssistants = () => api.get<AssistantLink[]>('/diary/assistants').then(r => r.data)
export const removeAssistant = (id: number) => api.delete(`/diary/assistants/${id}`)
export const getFasting = () => api.get<FastingState>('/diary/fasting').then(r => r.data)
export const startFast = (body: { plan?: string; hours?: number; started_at?: string }) => api.post<Fast>('/diary/fasting/start', body).then(r => r.data)
export const stopFast = () => api.post<Fast>('/diary/fasting/stop').then(r => r.data)
export const editFast = (id: number, body: { started_at?: string; ended_at?: string }) => api.patch<Fast>(`/diary/fasting/${id}`, body).then(r => r.data)
export const deleteFast = (id: number) => api.delete(`/diary/fasting/${id}`)

/** 13.4 -> "13h 24m" */
export function hoursText(h: number) {
  const m = Math.round(h * 60)
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`
}
/** For a datetime-local input: a Date as local "YYYY-MM-DDTHH:MM" */
export const toLocalInput = (d: Date) => `${ymd(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

// ---- dates ---------------------------------------------------------------
export const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const parseYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
export const todayYmd = () => ymd(new Date())
export const addDays = (s: string, n: number) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d) }

export function dayLabel(s: string) {
  const t = todayYmd()
  if (s === t) return 'Today'
  if (s === addDays(t, -1)) return 'Yesterday'
  if (s === addDays(t, 1)) return 'Tomorrow'
  return parseYmd(s).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })
}

// ---- units (everything is stored metric) ---------------------------------
const LB = 2.2046226
export const kgToLb = (kg: number) => kg * LB
export const lbToKg = (lb: number) => lb / LB
export const mlToOz = (ml: number) => ml / 29.5735
export const ozToMl = (oz: number) => oz * 29.5735

export const weightUnit = (u: Units) => (u === 'us' ? 'lb' : 'kg')
export const showWeight = (kg: number | null | undefined, u: Units) =>
  kg == null ? '' : String(Math.round((u === 'us' ? kgToLb(kg) : kg) * 10) / 10)
export const parseWeight = (text: string, u: Units) => {
  const n = parseFloat(text)
  return Number.isFinite(n) && n > 0 ? Math.round((u === 'us' ? lbToKg(n) : n) * 100) / 100 : null
}
export const showWater = (ml: number, u: Units) =>
  u === 'us' ? `${Math.round(mlToOz(ml))} oz` : ml >= 1000 ? `${Math.round(ml / 100) / 10} L` : `${Math.round(ml)} ml`
export const cmToFtIn = (cm: number) => { const t = Math.round(cm / 2.54); return { ft: Math.floor(t / 12), inch: t % 12 } }
export const ftInToCm = (ft: number, inch: number) => Math.round((ft * 12 + inch) * 2.54)

export const round = (n: number | null | undefined) => (n == null ? 0 : Math.round(n))

// ---- workouts --------------------------------------------------------------
export type Intensity = 'easy' | 'moderate' | 'hard'
export interface WorkoutActivity {
  key: string; name: string; emoji: string; met: number; distance: boolean; aliases: string[]
  levels: Record<Intensity, number> | null
}
export interface CustomWorkout { id: number; name: string; met: number; minutes: number; emoji: string }
export interface RecentWorkout {
  activity: string | null; custom_id: number | null; name: string; minutes: number
  distance_km: number | null; intensity: Intensity | null
}
export interface WorkoutCatalog {
  categories: { key: string; label: string; activities: WorkoutActivity[] }[]
  custom: CustomWorkout[]; recent: RecentWorkout[]; weight_kg: number | null; weight_assumed: boolean
}
export interface WorkoutEntry {
  id: number; day: string; activity: string | null; custom_id: number | null; name: string; emoji: string
  minutes: number; distance_km: number | null; intensity: Intensity | null; met: number | null
  kcal: number; kcal_edited: boolean; source: 'preset' | 'custom' | 'ai'; notes: string | null
}
export interface WorkoutInput {
  day?: string; activity?: string | null; custom_id?: number | null; minutes: number
  distance_km?: number | null; intensity?: Intensity | null; kcal?: number | null; notes?: string | null
}
export interface WorkoutEstimate { name: string; met: number; kcal: number; weight_assumed: boolean; speed_kmh?: number | null }

export const getWorkoutCatalog = () => api.get<WorkoutCatalog>('/diary/workouts/catalog').then(r => r.data)
export const estimateWorkout = (body: WorkoutInput) => api.post<WorkoutEstimate>('/diary/workouts/estimate', body).then(r => r.data)
export const addWorkout = (body: WorkoutInput) => api.post<WorkoutEntry>('/diary/workouts', body).then(r => r.data)
export const updateWorkout = (id: number, body: Partial<WorkoutInput> & { recalculate?: boolean; clear_distance?: boolean }) =>
  api.patch<WorkoutEntry>(`/diary/workouts/${id}`, body).then(r => r.data)
export const deleteWorkout = (id: number) => api.delete(`/diary/workouts/${id}`)
export const addCustomWorkout = (body: { name: string; met?: number; kcal_per_hour?: number; minutes?: number; emoji?: string }) =>
  api.post<CustomWorkout>('/diary/workouts/custom', body).then(r => r.data)
export const deleteCustomWorkout = (id: number) => api.delete(`/diary/workouts/custom/${id}`)

export const KM_PER_MI = 1.609344
/** "2.5 mi" / "4 km" for the person's units */
export function showDistance(km: number | null | undefined, units: Units): string {
  if (!km) return ''
  const v = units === 'us' ? km / KM_PER_MI : km
  return `${Math.round(v * 100) / 100} ${units === 'us' ? 'mi' : 'km'}`
}
export function showMinutes(m: number): string {
  const h = Math.floor(m / 60), r = Math.round(m % 60)
  return h ? `${h} h${r ? ` ${r} min` : ''}` : `${r} min`
}

/** The next servings count up or down: by halves under one, whole servings above */
export function stepServings(n: number, dir: 1 | -1): number {
  if (dir > 0) return n < 1 ? Math.min(1, n + 0.5) : Math.floor(n) + 1
  return n > 1 ? Math.ceil(n) - 1 : Math.max(0.5, n - 0.5)
}
export const showServings = (n: number) => (n === 0.5 ? '½' : Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10))
