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
}
export type ProfileInput = Partial<Omit<DiaryProfile, 'age'>>
export interface Suggestion {
  goal: Goal; age: number; maintenance_kcal: number; kcal_target: number
  protein_g: number; carbs_g: number; fat_g: number; water_ml: number; floored: boolean
}
export interface Targets { kcal: number | null; protein: number | null; carbs: number | null; fat: number | null; water: number }
export interface Totals { kcal: number; protein: number; carbs: number; fat: number; fiber: number; sugar: number }

export interface FoodEntry {
  id: number; day: string; meal: Meal; name: string; amount: string | null
  kcal: number; protein: number; carbs: number; fat: number
  fiber: number | null; sugar: number | null
  source: 'manual' | 'photo' | 'ai' | 'search' | 'barcode' | 'saved'; photo_url: string | null
}
export type EntryInput = Pick<FoodEntry, 'day' | 'meal' | 'name'> &
  Partial<Pick<FoodEntry, 'amount' | 'kcal' | 'protein' | 'carbs' | 'fat' | 'fiber' | 'sugar' | 'source' | 'photo_url'>>

export interface DaySummary {
  day: string; entries: FoodEntry[]; totals: Totals; meals: Record<Meal, Totals>
  target: Targets; remaining_kcal: number | null
  water_ml: number; water: { id: number; ml: number }[]
  weight_kg: number | null; has_profile: boolean; units: Units
}

export interface Bucket {
  key: string; label: string; logged: boolean
  kcal: number; protein: number; carbs: number; fat: number; water_ml: number; days_logged: number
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
