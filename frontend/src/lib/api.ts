import axios from 'axios'
import { clearSession, resumeSession } from './session'

const api = axios.create({ baseURL: '/api' })

// The instance snapshots global defaults at creation, so the login token set on
// axios.defaults never reaches these requests — attach it per-request instead.
// Always the latest token: it is refreshed behind the scenes (see lib/session.ts)
function attachToken(config: any) {
  const token = localStorage.getItem('hh_token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
}

/** A 401 first tries to get this device a fresh token and repeats the request once;
 *  only a device that is really signed out goes to the sign-in page. */
async function onUnauthorized(error: any) {
  const config = error.config
  // A temporary password (pick your own first), or a Cloudflare email nobody linked yet: the sign-in page explains
  const code = error.response?.status === 403 ? error.response?.data?.detail?.code : null
  if ((code === 'must_change_password' || code === 'cf_unlinked') && !window.location.pathname.startsWith('/login')) {
    if (code === 'must_change_password') localStorage.setItem('hh_must_change', '1')
    window.location.href = '/login'
    return Promise.reject(error)
  }
  const isAuthCall = /\/auth\/(login|resume|logout)/.test(config?.url || '')
  if (error.response?.status !== 401 || isAuthCall || window.location.pathname.startsWith('/login')) {
    return Promise.reject(error)
  }
  if (!config._retried) {
    const fresh = await resumeSession()
    if (fresh && fresh !== 'offline') {
      config._retried = true
      config.headers.Authorization = `Bearer ${fresh.access_token}`
      return axios.request(config)
    }
    if (fresh === 'offline') return Promise.reject(error)
  }
  clearSession()
  window.location.href = '/login'
  return Promise.reject(error)
}

api.interceptors.request.use(attachToken)
api.interceptors.response.use(r => r, onUnauthorized)
// Some pages call the bare global axios — give it the same behavior.
axios.interceptors.request.use(attachToken)
axios.interceptors.response.use(r => r, onUnauthorized)

/** One level of the location tree: a room (depth 0) or a spot inside one, to any depth.
 *  GET /locations/ returns them in tree order: each room followed by what's inside it. */
export interface Location {
  id: number; name: string; parent_id: number | null; icon?: string | null; description?: string | null
  depth: number
  /** Names from the room down: ['Office', 'Bookshelf', 'Right side'] */
  path: string[]; path_label: string
  /** Items stored at exactly this level / here plus everything inside it */
  item_count: number; total_count: number; child_count: number
}
export interface Category { id: number; name: string; icon?: string; color?: string }
export interface Item {
  id: number; name: string; description?: string
  quantity?: number; unit?: string; author?: string
  track_stock?: boolean; low_stock_threshold?: number
  /** What the family chose: false = off, true = on, null = default (on for consumables) */
  track_choice?: boolean | null
  /** name is the full path ('Office › Bookshelf › Right side'); leaf is this level only */
  location?: { id: number; name: string; leaf?: string; room?: string; room_id?: number; path?: string[] }
  category?: { id: number; name: string; icon?: string; color?: string }
  notes?: string; is_low_stock: boolean
  image_url?: string | null
  expiration_date?: string | null; is_expired?: boolean; expires_soon?: boolean
  /** Cans and jars are warned about 3 months before their date */
  canned?: boolean; days_left?: number | null; use_up_soon?: boolean
  /** The opened package: with pack_unit, open_amount counts pieces ("1 bagel");
   *  without it, open_amount is a fraction of the package (0.25). null = nothing open. */
  pack_size?: number | null; pack_unit?: string | null; open_amount?: number | null
  open_fraction?: number | null; open_label?: string | null; effective_quantity?: number | null
  created_at: string; updated_at?: string
}
export interface Stats {
  total_items: number; low_stock_count: number
  by_category: { name: string; color?: string; icon?: string; count: number }[]
  recent_activity: { action: string; item: string; by: string; details: string; at: string }[]
}

export const getItems = (params?: Record<string, unknown>) =>
  api.get<Item[]>('/items/', { params }).then(r => r.data)

/** Items whose names look like cans and aren't marked yet: for the family to confirm */
export const getCannedSuggestions = () => api.get<Item[]>('/items/canned-suggestions').then(r => r.data)
export const markCanned = (ids: number[], canned = true) =>
  api.post<{ ok: boolean; updated: number }>('/items/bulk-canned', { ids, canned }).then(r => r.data)

export const getStats = () => api.get<Stats>('/items/stats').then(r => r.data)
export const getLocations = () => api.get<Location[]>('/locations/').then(r => r.data)
export const getCategories = () => api.get<Category[]>('/categories/').then(r => r.data)

export const createItem = (data: Partial<Item>) =>
  api.post<Item>('/items/', data).then(r => r.data)

export const updateItem = (id: number, data: Partial<Item>) =>
  api.patch<Item>(`/items/${id}`, data).then(r => r.data)

export const deleteLocation = (id: number) =>
  api.delete<{ ok: boolean; moved_items: number; moved_spots: number }>(`/locations/${id}`).then(r => r.data)

/** Native-select label for a location: indented under its parent */
export const locationOptionLabel = (l: Location) => '\u00A0\u00A0\u00A0'.repeat(l.depth) + (l.depth ? '\u2514 ' : '') + l.name

export const bulkDeleteItems = (ids: number[]) =>
  api.post<{ ok: boolean; deleted: number }>('/items/bulk-delete', { ids }).then(r => r.data)

/** location_id null = no location */
export const bulkMoveItems = (ids: number[], location_id: number | null) =>
  api.post<{ ok: boolean; moved: number; location: string }>('/items/bulk-move', { ids, location_id }).then(r => r.data)

export const deleteItem = (id: number) =>
  api.delete(`/items/${id}`).then(r => r.data)

/** 'one' = take one piece from the open package; 'opened' = the open package is finished */
export const useItem = (id: number, what: 'one' | 'opened') =>
  api.post<Item>(`/items/${id}/use`, { what }).then(r => r.data)

/** Which of Emerald's brains answered; `fallback` means the backup did */
export interface ChatBrain { provider: string; label?: string; model?: string | null; fallback?: boolean }
/** An open "where should this go?" question; answer it with clarifyChat */
export interface ChatPending {
  id: string; type: 'location' | 'confirm'; question: string; items: string[]; options: string[]
  placements?: { item: string; location: string | null }[]
}
export interface RecipeCard { id: number; title: string; image_url?: string | null }
/** What one Emerald request changed; `id` is what Undo needs */
export interface ChangeCard { id: number; count: number; lines: string[]; more: number; undone: boolean; label?: string | null }
export interface ChatOpen { label: string; path: string }
export interface ChatResponse {
  reply: string; action: string; brain?: ChatBrain | null; pending?: ChatPending | null
  /** Recipes Emerald saved from the message (`recipe` is set when there's exactly one) */
  recipes?: RecipeCard[] | null
  recipe?: RecipeCard | null
  changes?: ChangeCard | null
  open?: ChatOpen[] | null
}

const CHAT_SOURCE = 'dashboard'

/** Where in the app the person is, so "this recipe" and "what's in here" make sense */
export interface ChatContext { path: string; recipe_id?: number; location_id?: number }

export const chat = (message: string, context?: ChatContext) =>
  api.post<ChatResponse>('/chat/', { message, source: CHAT_SOURCE, context }).then(r => r.data)

export const chatPhoto = (file: File | Blob, message = '') => {
  const form = new FormData()
  form.append('file', file, (file as File).name || 'photo.jpg')
  form.append('message', message)
  form.append('source', CHAT_SOURCE)
  return api.post<ChatResponse>('/chat/photo', form, { timeout: 300000 }).then(r => r.data)
}

export interface ChatHistoryRow {
  id: number; role: 'user' | 'emerald'; text: string; created_at: string
  meta?: (Partial<ChatResponse> & { image?: string }) | null
}
export const getChatHistory = () => api.get<ChatHistoryRow[]>('/chat/history').then(r => r.data)
export const clearChatHistory = () => api.delete('/chat/history').then(r => r.data)
export const undoChanges = (id: number) =>
  api.post<{ ok: boolean; reply: string; changes: ChangeCard }>(`/chat/undo/${id}`).then(r => r.data)

export const clarifyChat = (pendingId: string, choice: string) =>
  api.post<ChatResponse>('/chat/clarify', { source: CHAT_SOURCE, pending_id: pendingId, choice }).then(r => r.data)

/** One of Emerald's brains, as GET /settings/brain-status reports it */
export interface Brain {
  provider: string; label: string; model: string | null
  /** Codex: signed in. Others: reachable / key saved */
  ready: boolean; detail: string
  /** Epoch seconds: skipped after a failure until then */
  paused_until: number | null
  last_error: string | null
}
export interface BrainStatus { primary: Brain | null; backup: Brain | null; active: 'primary' | 'backup' | null }

export const getBrainStatus = () => api.get<BrainStatus>('/settings/brain-status').then(r => r.data)

export interface CodexLogin {
  status: 'idle' | 'starting' | 'pending' | 'signed_in' | 'error'
  url: string | null; code: string | null; expires_at: number | null; error: string | null
  signed_in?: boolean; detail?: string
}
export const startCodexLogin = () => api.post<CodexLogin>('/settings/codex/login').then(r => r.data)
export const getCodexLogin = () => api.get<CodexLogin>('/settings/codex/login').then(r => r.data)
export const codexLogout = () => api.post('/settings/codex/logout').then(r => r.data)
export const testBrain = (target: 'primary' | 'backup') =>
  api.post<{ ok: boolean; provider?: string; label?: string; reply?: string; error?: string }>(
    `/settings/test-llm?target=${target}`).then(r => r.data)

export const createLocation = (data: { name: string; parent_id?: number | null; icon?: string }) =>
  api.post<Location>('/locations/', data).then(r => r.data)

/** Set move: true to apply parent_id (null makes it a room) */
export const updateLocation = (id: number, data: { name?: string; parent_id?: number | null; move?: boolean; icon?: string; description?: string }) =>
  api.patch<Location>(`/locations/${id}`, data).then(r => r.data)

export const updateCategory = (id: number, data: { name?: string; icon?: string; color?: string }) =>
  api.patch<Category>(`/categories/${id}`, data).then(r => r.data)

export const createCategory = (data: { name: string; icon?: string; color?: string }) =>
  api.post<Category>('/categories/', data).then(r => r.data)

// ---- Calendar ----
export interface CalendarEvent {
  id: number; title: string; description?: string
  start: string; end?: string | null; all_day: boolean; color?: string | null
  read_only?: boolean
  /** chore-chart names in it; empty = everyone */
  people?: string[]
  /** from someone's own calendar */
  owner?: string; calendar?: string
}

export const getEvents = (start?: string, end?: string) =>
  api.get<CalendarEvent[]>('/calendar/', { params: { start, end } }).then(r => r.data)

export const createEvent = (data: Omit<CalendarEvent, 'id'>) =>
  api.post<CalendarEvent>('/calendar/', data).then(r => r.data)

export const updateEvent = (id: number, data: Partial<CalendarEvent>) =>
  api.patch<CalendarEvent>(`/calendar/${id}`, data).then(r => r.data)

export const deleteEvent = (id: number) =>
  api.delete(`/calendar/${id}`).then(r => r.data)

// ---- Meals ----
export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack'
export interface Meal {
  id: number; date: string; meal_type: MealType; title: string; notes?: string
  recipe_id?: number | null
}

export const getMeals = (start?: string, end?: string) =>
  api.get<Meal[]>('/meals/', { params: { start, end } }).then(r => r.data)

export const createMeal = (data: Omit<Meal, 'id'>) =>
  api.post<Meal>('/meals/', data).then(r => r.data)

export const updateMeal = (id: number, data: Partial<Meal>) =>
  api.patch<Meal>(`/meals/${id}`, data).then(r => r.data)

export const deleteMeal = (id: number) =>
  api.delete(`/meals/${id}`).then(r => r.data)

// ---- Leftovers: cooked food kept from a meal, with the last day it's good ----
export type LeftoverState = 'fresh' | 'soon' | 'last_day' | 'past' | 'frozen'
export interface Leftover {
  id: number; title: string; meal_plan_id: number | null; recipe_id: number | null; meal_type: MealType | null
  made_on: string; good_until: string; frozen: boolean; servings: number | null; note: string | null
  status: 'in' | 'eaten' | 'tossed'; finished_at: string | null; finished_by: string | null; created_by: string | null
  days_left: number; state: LeftoverState; line: string
}
export interface LeftoverList { leftovers: Leftover[]; default_days: number; finished?: Leftover[] }
export interface LeftoverSave {
  meal_plan_id?: number; title?: string; made_on?: string; days?: number; frozen?: boolean
  servings?: number | null; note?: string
}
export type LeftoverPatch = Partial<{
  title: string; days: number; good_until: string; servings: number; note: string; frozen: boolean
  status: 'in' | 'eaten' | 'tossed'; ate_some: boolean
}>

export const getLeftovers = (all = false) =>
  api.get<LeftoverList>('/leftovers/', { params: all ? { all: 1 } : {} }).then(r => r.data)
export const saveLeftovers = (data: LeftoverSave) => api.post<Leftover>('/leftovers/', data).then(r => r.data)
export const updateLeftover = (id: number, data: LeftoverPatch) =>
  api.patch<Leftover>(`/leftovers/${id}`, data).then(r => r.data)
export const deleteLeftover = (id: number) => api.delete(`/leftovers/${id}`).then(r => r.data)
export const planLeftover = (id: number, date: string, meal_type: MealType) =>
  api.post<{ meal: Meal; leftover: Leftover }>(`/leftovers/${id}/plan`, { date, meal_type }).then(r => r.data)

// ---- Chores ----
export interface Chore {
  id: number; title: string; description?: string; icon?: string
  assigned_to?: string; frequency: 'once' | 'daily' | 'weekly' | 'biweekly' | 'monthly'
  day_of_week?: number
  override_active?: boolean; original_assigned_to?: string
  part?: ChorePart; steps?: string[]; steps_done?: number[]; rotation?: string[]
  coins?: number; habit?: boolean; streak?: number
  done_this_period: boolean
  last_completed_at?: string; last_completed_by?: string
}

export type ChorePart = 'morning' | 'after_school' | 'evening' | 'anytime'

export interface PastChore {
  id: number; chore_id: number; title: string; icon?: string
  frequency: string; completed_at: string; completed_by?: string; coins?: number
}

export interface ChoreFields {
  title?: string; description?: string; icon?: string; assigned_to?: string; frequency?: string; day_of_week?: number
  part?: ChorePart; steps?: string[]; rotation?: string[]; coins?: number; habit?: boolean
}

export const getChores = () => api.get<Chore[]>('/chores/').then(r => r.data)

export const getPastChores = () => api.get<PastChore[]>('/chores/past').then(r => r.data)

export const clearPastChores = () => api.delete('/chores/past').then(r => r.data)

export const updateChore = (id: number, data: ChoreFields) =>
  api.patch<Chore>(`/chores/${id}`, data).then(r => r.data)

export const deleteChoreCompletion = (completionId: number) =>
  api.delete(`/chores/completions/${completionId}`).then(r => r.data)

export const reassignChore = (id: number, person: string | null, permanent: boolean) =>
  api.post<Chore>(`/chores/${id}/reassign`, { person, permanent }).then(r => r.data)

export const createChore = (data: ChoreFields & { title: string }) =>
  api.post<Chore>('/chores/', data).then(r => r.data)

export const completeChore = (id: number, completed_by?: string) =>
  api.post<Chore>(`/chores/${id}/complete`, { completed_by }).then(r => r.data)

export const uncompleteChore = (id: number) =>
  api.post<Chore>(`/chores/${id}/uncomplete`, {}).then(r => r.data)

export const deleteChore = (id: number) =>
  api.delete(`/chores/${id}`).then(r => r.data)

export const tickChoreStep = (id: number, index: number, done: boolean, completed_by?: string) =>
  api.post<Chore>(`/chores/${id}/step`, { index, done, completed_by }).then(r => r.data)

// ---- Reward shop (chore coins) ----
export interface Reward { id: number; title: string; icon?: string | null; cost: number }
export interface CoinBalance { member_id: number; name: string; icon?: string | null; photo_url?: string | null; color?: string | null; coins: number }
export interface RewardRequest {
  id: number; member_id: number; member?: string | null; reward_id?: number | null; title: string; icon?: string | null; cost: number
  status: 'waiting' | 'yes' | 'no'; decided_by?: string | null; created_at?: string | null; decided_at?: string | null
}
export interface RewardShop { rewards: Reward[]; balances: CoinBalance[]; waiting: RewardRequest[]; recent: RewardRequest[]; can_decide: boolean }

export const getRewards = () => api.get<RewardShop>('/rewards/').then(r => r.data)
export const addReward = (data: { title: string; icon?: string; cost: number }) => api.post<Reward>('/rewards/', data).then(r => r.data)
export const editReward = (id: number, data: { title?: string; icon?: string; cost?: number }) => api.patch<Reward>(`/rewards/${id}`, data).then(r => r.data)
export const removeReward = (id: number) => api.delete(`/rewards/${id}`).then(r => r.data)
export const askReward = (id: number, member_id: number) => api.post<RewardRequest>(`/rewards/${id}/ask`, { member_id }).then(r => r.data)
export const decideReward = (requestId: number, yes: boolean) => api.post<RewardRequest>(`/rewards/requests/${requestId}/decide`, { yes }).then(r => r.data)
export const cancelReward = (requestId: number) => api.post(`/rewards/requests/${requestId}/cancel`, {}).then(r => r.data)
export const giveCoins = (member_id: number, amount: number, reason?: string) =>
  api.post<{ member_id: number; coins: number }>('/rewards/coins', { member_id, amount, reason }).then(r => r.data)

// ---- Family ----
export interface FamilyMember { id: number; name: string; icon?: string; color?: string; photo_url?: string | null; birthday?: string | null; earns_coins?: boolean }

export const getFamily = () => api.get<FamilyMember[]>('/family/').then(r => r.data)

export const createFamilyMember = (data: { name: string; icon?: string; color?: string; photo_url?: string | null; birthday?: string | null; earns_coins?: boolean }) =>
  api.post<FamilyMember>('/family/', data).then(r => r.data)

export const updateFamilyMember = (id: number, data: { name?: string; icon?: string; color?: string; photo_url?: string | null; birthday?: string | null; earns_coins?: boolean }) =>
  api.patch<FamilyMember>(`/family/${id}`, data).then(r => r.data)

export const deleteFamilyMember = (id: number) =>
  api.delete(`/family/${id}`).then(r => r.data)

// ---- Users (admin) ----
export interface AppUser {
  id: number; username: string; role: 'admin' | 'member'
  email: string | null; two_factor: boolean; must_change_password: boolean
  account_kind?: 'person' | 'service'; family_member_id?: number | null; bot_login?: boolean
}

export const getUsers = () => api.get<AppUser[]>('/auth/users').then(r => r.data)

export const createUser = (data: { username: string; password: string; role: string; email?: string }) =>
  api.post<AppUser>('/auth/users', data).then(r => r.data)

export const deleteUser = (id: number) =>
  api.delete(`/auth/users/${id}`).then(r => r.data)
export const updateUser = (id: number, data: {
  role?: string; email?: string; account_kind?: 'person' | 'service'; family_member_id?: number | null
  username?: string; display_name?: string
}) =>
  api.patch<AppUser>(`/auth/users/${id}`, data).then(r => r.data)
export const resetUserPassword = (id: number, password: string, must_change: boolean) =>
  api.post(`/auth/users/${id}/password`, { password, must_change }).then(r => r.data)
export const resetUserTwoFactor = (id: number) => api.post(`/auth/users/${id}/reset-2fa`).then(r => r.data)

/** Someone who got through the Cloudflare sign-in but isn't linked to a login yet */
export interface PendingEmail { email: string; first_seen: string; last_seen: string; visits: number }
export const getPendingEmails = () => api.get<PendingEmail[]>('/auth/cf-pending').then(r => r.data)
export const linkPendingEmail = (email: string, user_id: number) =>
  api.post('/auth/cf-pending/link', { email, user_id }).then(r => r.data)
export const dismissPendingEmail = (email: string) => api.delete(`/auth/cf-pending/${encodeURIComponent(email)}`).then(r => r.data)

// ---- Your own security ----
export interface MySecurity { two_factor: boolean; recovery_codes_left: number; email: string | null; required: boolean }
export const getMySecurity = () => api.get<MySecurity>('/auth/security').then(r => r.data)
export const newRecoveryCodes = (password: string) =>
  api.post<{ recovery_codes: string[] }>('/auth/security/recovery-codes', { password }).then(r => r.data.recovery_codes)
export const setTwoFactorRequired = (required: boolean) => api.put('/auth/security/require', { required }).then(r => r.data)

/** A phone, tablet or computer that is signed in (server times are UTC) */
export interface SignedInDevice {
  id: number; username: string; device: string | null
  created_at: string; last_used_at: string; expires_at: string; current: boolean
}
export const getDevices = () => api.get<SignedInDevice[]>('/auth/sessions').then(r => r.data)
export const signOutDevice = (id: number) => api.delete(`/auth/sessions/${id}`).then(r => r.data)

// ---- Recipes ----
export interface PantrySummary { have: number; total: number; missing: string[] }
export interface PantryLine {
  text: string; status: 'have' | 'missing' | 'staple' | 'heading'
  item?: string; location?: string | null
}
export interface RecipeDraft {
  title: string; description?: string | null; servings?: string | null
  prep_minutes?: number | null; cook_minutes?: number | null
  ingredients: string[]; steps: string[]; tags: string[]
  cuisine?: string | null; source_url?: string | null; image_url?: string | null
  notes?: string | null; favorite?: boolean
  /** Import only: 'page' = read from the site's recipe data, 'emerald' = Emerald structured it */
  imported_by?: 'page' | 'emerald'
}
export interface Recipe extends RecipeDraft {
  id: number; total_minutes: number | null; favorite: boolean
  /** Where the photo came from: the family's own, a web link, or drawn by Emerald */
  image_source?: 'photo' | 'web' | 'ai' | null
  /** The web page a found photo came from */
  image_credit_url?: string | null
  /** The recipe card or cookbook page it was read from */
  card_image_url?: string | null
  created_by?: string; created_at?: string; updated_at?: string
  deleted_at?: string | null; days_left?: number
  pantry?: PantrySummary
  pantry_lines?: PantryLine[]
  planned?: { id: number; date: string; meal_type: MealType }[]
}
export type RecipeSort = 'recent' | 'title' | 'cookable' | 'quick'

export const getRecipes = (params: { q?: string; tag?: string; sort?: RecipeSort } = {}) =>
  api.get<Recipe[]>('/recipes/', { params }).then(r => r.data)
export const getRecipe = (id: number) => api.get<Recipe>(`/recipes/${id}`).then(r => r.data)
export const createRecipe = (data: RecipeDraft) => api.post<Recipe>('/recipes/', data).then(r => r.data)
export const updateRecipe = (id: number, data: Partial<RecipeDraft>) =>
  api.patch<Recipe>(`/recipes/${id}`, data).then(r => r.data)
export const setRecipePhoto = (id: number, image_url: string | null) =>
  api.patch<Recipe>(`/recipes/${id}`, { image_url }).then(r => r.data)
export const clearRecipeCard = (id: number) =>
  api.patch<Recipe>(`/recipes/${id}`, { card_image_url: null }).then(r => r.data)
/** Emerald draws a picture for the recipe (about a minute) */
export const drawRecipePhoto = (id: number) =>
  api.post<Recipe>(`/recipes/${id}/draw-photo`, undefined, { timeout: 200_000 }).then(r => r.data)
/** Emerald searches the internet for a photo of the dish (about a minute) */
export const findRecipePhoto = (id: number) =>
  api.post<Recipe>(`/recipes/${id}/find-photo`, undefined, { timeout: 200_000 }).then(r => r.data)
/** 'web' find online, 'ai' draw, 'web_then_ai' find and draw any it can't find */
export type PhotoMode = 'web' | 'ai' | 'web_then_ai'
export interface PhotoJob {
  running: boolean; mode: PhotoMode; total: number; done: number
  found: number; drawn: number; not_found: number; failed: number
  current: string | null; error: string | null; started_at: number | null; finished_at: number | null
}
export const fillMissingPhotos = (mode: PhotoMode) =>
  api.post<PhotoJob>('/recipes/photos/fill-missing', { mode }).then(r => r.data)
export const getPhotoJob = () => api.get<PhotoJob>('/recipes/photos/status').then(r => r.data)
export const deleteRecipe = (id: number) => api.delete(`/recipes/${id}`).then(r => r.data)
export const restoreRecipe = (id: number) => api.post<Recipe>(`/recipes/${id}/restore`).then(r => r.data)
export const getRecipeTrash = () => api.get<Recipe[]>('/recipes/trash').then(r => r.data)
export const importRecipe = (data: { url?: string; text?: string }) =>
  api.post<RecipeDraft>('/recipes/import', data).then(r => r.data)
export const planRecipe = (id: number, date: string, meal_type: MealType) =>
  api.post<Meal>(`/recipes/${id}/plan`, { date, meal_type }).then(r => r.data)

/** Hand a downloaded file to the browser (phones open the PDF viewer, where it can be saved or shared) */
function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

function pdfName(title: string) {
  return (title.normalize('NFKD').replace(/[^\w\- ]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'recipe') + '.pdf'
}

/** One recipe as a PDF */
export const downloadRecipePdf = async (id: number, title: string, photos = true) => {
  const r = await api.get<Blob>(`/recipes/${id}/pdf`, { params: { photos }, responseType: 'blob', timeout: 120000 })
  saveFile(r.data, pdfName(title))
}

/** A cookbook PDF with a cover and contents; no ids = every recipe */
export const downloadCookbookPdf = async (opts: { ids?: number[]; title: string; photos: boolean }) => {
  const r = await api.get<Blob>('/recipes/export.pdf', {
    params: { ids: opts.ids?.join(','), title: opts.title, photos: opts.photos },
    responseType: 'blob', timeout: 300000,
  })
  saveFile(r.data, pdfName(opts.title || 'cookbook'))
}

// ---- Photos ----
/** Stored photos come back as /media/<name>.jpg; the app reaches them through the /api proxy.
 *  Anything else (an old remote link, a data URL) is used as it is. */
export function mediaUrl(url?: string | null, thumb = false) {
  if (!url) return undefined
  if (!url.startsWith('/media/')) return url
  return '/api' + (thumb ? url.replace(/\.jpg$/, '_t.jpg') : url)
}

export const uploadPhoto = (file: Blob, name = 'photo.jpg') => {
  const form = new FormData()
  form.append('file', file, name)
  return api.post<{ url: string }>('/media/upload', form, { timeout: 120000 }).then(r => r.data.url)
}
export const photoFromLink = (url: string) =>
  api.post<{ url: string }>('/media/from-url', { url }).then(r => r.data.url)

// ---- Shopping ----
export interface ShoppingLine {
  id: number; name: string; amount?: string | null; note?: string | null
  source: string; item_id?: number | null; recipe_id?: number | null
  added_by?: string | null; checked: boolean; created_at?: string | null
}
export interface ShoppingSuggestion { item_id: number; name: string; quantity?: number | null; unit?: string | null; open_label?: string | null }

export interface DailyVerse {
  available: boolean; chosen?: string; reference?: string; version?: string; verses?: { ref: string; text: string }[]
}
export interface BibleVersions { available: boolean; versions: { code: string; name: string }[]; chosen: string | null }
/** Today's scripture from the offline Bible ({available: false} where it isn't installed), in the person's version. */
export const getDailyVerse = (version?: string) =>
  api.get<DailyVerse>('/bible/daily', { params: version ? { version } : undefined }).then(r => r.data)
export const getBibleVersions = () => api.get<BibleVersions>('/bible/versions').then(r => r.data)

// ---- Memory verses ----
export type MemoryRating = 'again' | 'almost' | 'good' | 'easy'
export interface MemoryVerse {
  id: number; member_id: number; reference: string; version: string; text: string
  interval_days: number; due: string; is_due: boolean; reviews: number; learned: boolean
  last_rating?: MemoryRating | null; gaps: Record<MemoryRating, number>
}
export interface MemoryPerson {
  member_id: number; name: string; icon?: string | null; photo_url?: string | null; color?: string | null
  verses: MemoryVerse[]; due: number; learned: number
}
export interface MemoryWeek { reference: string; version: string; text: string; since: string; learning?: number; learned?: number }
export interface MemoryFamily { people: MemoryPerson[]; week: MemoryWeek | null; me: number | null; available: boolean; can_set_week: boolean }

export const getMemory = () => api.get<MemoryFamily>('/memory/').then(r => r.data)
export const addMemoryVerse = (member_id: number, reference: string, version?: string) =>
  api.post<MemoryVerse>('/memory/', { member_id, reference, version: version || undefined }).then(r => r.data)
export const removeMemoryVerse = (id: number) => api.delete(`/memory/${id}`).then(r => r.data)
export const reviewMemoryVerse = (id: number, rating: MemoryRating) =>
  api.post<MemoryVerse>(`/memory/${id}/review`, { rating }).then(r => r.data)
export const setMemoryWeek = (reference: string, version: string | undefined, add_for: number[]) =>
  api.put<{ week: MemoryWeek; added_for: string[] }>('/memory/week', { reference, version: version || undefined, add_for }).then(r => r.data)
export const clearMemoryWeek = () => api.delete('/memory/week').then(r => r.data)
export const setBibleVersion = (version: string) => api.put<{ chosen: string }>('/bible/version', { version }).then(r => r.data)
export const getShopping = () => api.get<ShoppingLine[]>('/shopping/').then(r => r.data)
export const getShoppingSuggestions = () => api.get<ShoppingSuggestion[]>('/shopping/suggestions').then(r => r.data)
export const addShopping = (data: { name: string; amount?: string; note?: string; item_id?: number }) =>
  api.post<ShoppingLine & { already_on_list: boolean }>('/shopping/', data).then(r => r.data)
export const updateShopping = (id: number, data: { name?: string; amount?: string; note?: string }) =>
  api.patch<ShoppingLine>(`/shopping/${id}`, data).then(r => r.data)
export const checkShopping = (id: number, checked: boolean) =>
  api.post<ShoppingLine>(`/shopping/${id}/check`, { checked }).then(r => r.data)
export const deleteShopping = (id: number) => api.delete(`/shopping/${id}`).then(r => r.data)
export const shoppingFromRecipe = (recipeId: number) =>
  api.post<{ added: string[]; already_on_list: number }>(`/shopping/from-recipe/${recipeId}`).then(r => r.data)
/** Clear the cart. Each of `items` goes into the inventory: restocks what's there, or a new item (in location_id if given). */
export const doneShopping = (items: { id: number; quantity?: number; location_id?: number | null }[]) =>
  api.post<{ ok: boolean; cleared: number; restocked: string[]; created: string[] }>('/shopping/done', { items }).then(r => r.data)

/** The server's error message, for toasts */
export const errorText = (e: unknown, fallback = 'Something went wrong') => {
  const err = e as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = err?.response?.data?.detail
  return typeof detail === 'string' ? detail : err?.message || fallback
}

export default api

// ---- The kitchen wall: its settings, weather, kitchen timers and countdowns
export interface DisplayConfig {
  idle_minutes: number; holidays: boolean; weather_place: string; weather_set: boolean; weather_units: 'f' | 'c'
}
export interface WeatherPart { label: string; icon: 'clear' | 'partly' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'storm' }
export interface Weather {
  configured: boolean; place: string; units: 'f' | 'c'; stale: boolean
  reading: null | {
    fetched_at: string
    current: WeatherPart & { temp: number | null; is_day: boolean }
    today: WeatherPart & { high: number | null; low: number | null; rain_chance: number | null }
  }
}
export interface Place { label: string; lat: number; lon: number }
export interface KitchenTimer { id: number; label: string; seconds: number; left: number; paused: boolean; done: boolean; created_by?: string }
export interface TimerList { timers: KitchenTimer[]; server_time: string }
export interface Countdown { id: number; title: string; day: string; icon?: string | null; days_left: number }
export interface Upcoming {
  kind: 'countdown' | 'birthday' | 'holiday'; id?: number; title: string; icon: string; day: string; days_left: number
  member?: string; member_id?: number
}

export const getDisplayConfig = () => api.get<DisplayConfig>('/display/config').then(r => r.data)
export const saveDisplayConfig = (data: Partial<DisplayConfig> & { weather_lat?: number; weather_lon?: number }) =>
  api.put<DisplayConfig>('/display/config', data).then(r => r.data)
export const findPlaces = (q: string) => api.get<Place[]>('/display/places', { params: { q } }).then(r => r.data)
export const getWeather = () => api.get<Weather>('/display/weather').then(r => r.data)
export const getTimers = () => api.get<TimerList>('/display/timers').then(r => r.data)
export const startTimer = (label: string, seconds: number) =>
  api.post<TimerList>('/display/timers', { label, seconds }).then(r => r.data)
export const pauseTimer = (id: number) => api.post<TimerList>(`/display/timers/${id}/pause`).then(r => r.data)
export const resumeTimer = (id: number) => api.post<TimerList>(`/display/timers/${id}/resume`).then(r => r.data)
export const addTimerTime = (id: number, seconds = 60) =>
  api.post<TimerList>(`/display/timers/${id}/add`, { seconds }).then(r => r.data)
export const stopTimer = (id: number) => api.delete<TimerList>(`/display/timers/${id}`).then(r => r.data)
export const getCountdowns = () => api.get<Countdown[]>('/countdowns/').then(r => r.data)
export const getUpcoming = () => api.get<Upcoming[]>('/countdowns/upcoming').then(r => r.data)
export const createCountdown = (data: { title: string; day: string; icon?: string }) =>
  api.post<Countdown>('/countdowns/', data).then(r => r.data)
export const updateCountdown = (id: number, data: { title?: string; day?: string; icon?: string }) =>
  api.patch<Countdown>(`/countdowns/${id}`, data).then(r => r.data)
export const deleteCountdown = (id: number) => api.delete(`/countdowns/${id}`).then(r => r.data)

// ---- Me: each person's own space
export interface MyEvent extends CalendarEvent { source: 'mine' | 'family' }
export interface MyDiaryToday {
  eaten: number; burned: number; net: number; left: number | null; goal: number | null
  water_ml: number; water_goal_ml: number; units: 'us' | 'metric'; workouts: number
  weight: { kg: number; day: string } | null
  fast: { id: number; started_at: string; plan?: string; hours: number; target_hours?: number } | null
  fast_plan: string
}
export interface MeToday {
  account_kind: 'person' | 'service'; username: string
  member: { id: number; name: string; icon?: string | null; color?: string | null; photo_url?: string | null } | null
  family_view?: boolean; needs_setup?: boolean
  diary?: MyDiaryToday | null
  events?: MyEvent[]; calendars?: number; chores?: Chore[]; rewards_waiting?: number; verses_due?: number
}
export interface PersonToPick { id: number; name: string; icon?: string | null; photo_url?: string | null; free: boolean }
export interface MyCalendar {
  id: number; name: string; color: string | null; share_with_family: boolean; link_ends: string | null
  last_ok_at: string | null; last_error: string | null; events_ahead?: number; error?: string | null
}
export const getMeToday = () => api.get<MeToday>('/me/today').then(r => r.data)
export const getPeopleToPick = () => api.get<PersonToPick[]>('/me/people').then(r => r.data)
export const linkMe = (member_id: number) => api.post('/me/link', { member_id }).then(r => r.data)
/** Change my own name (what HomeHub shows) and/or my login name */
export const renameMe = (data: { display_name?: string; username?: string }) =>
  api.put<{ username: string; member: MeToday['member'] }>('/me/name', data).then(r => r.data)
export const getMyCalendars = () => api.get<MyCalendar[]>('/me/calendars').then(r => r.data)
export const addMyCalendar = (data: { name: string; url: string; color?: string; share_with_family?: boolean }) =>
  api.post<MyCalendar>('/me/calendars', data).then(r => r.data)
export const editMyCalendar = (id: number, data: { name?: string; url?: string; color?: string; share_with_family?: boolean }) =>
  api.patch<MyCalendar>(`/me/calendars/${id}`, data).then(r => r.data)
export const testMyCalendar = (id: number) => api.post<MyCalendar>(`/me/calendars/${id}/test`).then(r => r.data)
export const removeMyCalendar = (id: number) => api.delete(`/me/calendars/${id}`).then(r => r.data)
export const getMyEvents = (start: string, end: string) =>
  api.get<CalendarEvent[]>('/me/events', { params: { start, end } }).then(r => r.data)

// ---- Family note board ----
export interface NoteStroke { c: string; w: number; p: [number, number][] }
export interface FamilyNote { id: number; created_by?: string | null; created_at?: string | null; width: number; height: number; strokes: NoteStroke[] }

export const getCurrentNote = () => api.get<{ note: FamilyNote | null }>('/notes/current').then(r => r.data.note)
export const getRecentNotes = () => api.get<FamilyNote[]>('/notes/').then(r => r.data)
export const postNote = (strokes: NoteStroke[]) => api.post<FamilyNote>('/notes/', { strokes }).then(r => r.data)
export const noteAgain = (id: number) => api.post<FamilyNote>(`/notes/${id}/again`, {}).then(r => r.data)
export const deleteNote = (id: number) => api.delete(`/notes/${id}`).then(r => r.data)

// ---- Vitamins and medicine (private to each person) ----
export type MedKind = 'vitamin' | 'medicine'
export interface Medicine {
  id: number; name: string; kind: MedKind; dose: string | null; times: string[]; days: number[]; note: string | null
  remind: boolean; stock: number | null; per_dose: number; refill_at: number | null; paused: boolean; low: boolean
  as_needed: boolean; last_taken: string | null
}
export interface MedDose {
  medicine_id: number; name: string; kind: MedKind; dose: string | null; note: string | null; slot: string
  status: 'taken' | 'skipped' | null; at: string | null; due: boolean; low: boolean
}
export interface MedsData { medicines: Medicine[]; today: MedDose[]; telegram_linked: boolean; diary_set_up: boolean }
export type MedFields = Partial<Pick<Medicine, 'name' | 'kind' | 'dose' | 'times' | 'days' | 'note' | 'remind' | 'stock' | 'per_dose' | 'refill_at' | 'paused'>>
export interface MedHistory { days: string[]; medicines: { id: number; name: string; as_needed: boolean; cells: { day: string; due: number; taken: number; skipped: number }[] }[] }

export const getMeds = () => api.get<MedsData>('/meds/').then(r => r.data)
export const addMed = (data: MedFields) => api.post<Medicine>('/meds/', data).then(r => r.data)
export const editMed = (id: number, data: MedFields) => api.patch<Medicine>(`/meds/${id}`, data).then(r => r.data)
export const removeMed = (id: number) => api.delete(`/meds/${id}`).then(r => r.data)
/** A scheduled dose (slot) or an as-needed one (no slot = now) */
export const takeMed = (id: number, slot?: string | null, status: 'taken' | 'skipped' = 'taken') =>
  api.post<{ medicine: Medicine; today: MedDose[] }>(`/meds/${id}/dose`, { slot: slot || undefined, status }).then(r => r.data)
export const undoMed = (id: number, slot: string) =>
  api.delete<{ medicine: Medicine; today: MedDose[] }>(`/meds/${id}/dose`, { params: { slot } }).then(r => r.data)
export const getMedHistory = (days = 14) => api.get<MedHistory>('/meds/history', { params: { days } }).then(r => r.data)

// ── Themes: holiday and season designs (see GLOSSARY.md) ─────────────────────────
/** The theme showing for someone or on the wall right now. id null = the plain look */
export interface ResolvedTheme {
  id: string | null; variant: string | null; name: string; variant_name: string | null
  /** CSS class for <html> or a preview wrapper ('' for the plain look) */
  class: string
  source: 'trial' | 'pinned' | 'holiday' | 'season' | 'birthday' | 'personal' | 'plain'
  greeting: string | null; family_name: string | null
  countdown: { title: string; day: string; days: number } | null
  /** Advent wreath candles lit (0–5); null outside Advent and Christmas */
  advent: number | null
  /** Snow, stars and the like on the wall */
  motion: boolean
  trial_until?: string
}
export interface ThemeEntry {
  id: string; name: string; kind: 'holiday' | 'season' | 'birthday'; when: string | null
  variants: { id: string; name: string; class: string }[]
  family_variant: string; approved: boolean; in_window: boolean
}
export interface FamilyThemeSettings {
  pinned: { id: string; variant?: string | null } | null
  seasons: boolean; motion: boolean; family_name: string
  trial: { id: string; variant?: string | null; until: string } | null
}
export interface ThemeCatalog {
  themes: ThemeEntry[]; family: FamilyThemeSettings
  /** choice: 'family', 'plain' or '<theme>:<variant>' */
  mine: { choice: string; kind: string; variant: string | null }
}
export const getCurrentThemes = () => api.get<{ wall: ResolvedTheme; mine: ResolvedTheme }>('/themes/current').then(r => r.data)
export const getThemeCatalog = () => api.get<ThemeCatalog>('/themes/catalog').then(r => r.data)
export const putFamilyThemes = (data: {
  pinned?: { id: string; variant?: string | null }; unpin?: boolean; variants?: Record<string, string>
  approved?: Record<string, boolean>; seasons?: boolean; motion?: boolean; family_name?: string
}) => api.put('/themes/family', data).then(r => r.data)
export const tryThemeOnWall = (id: string, variant?: string | null) => api.post('/themes/trial', { id, variant }).then(r => r.data)
export const stopThemeTrial = () => api.delete('/themes/trial').then(r => r.data)
export const putMyTheme = (choice: string) => api.put<{ choice: string; mine: ResolvedTheme }>('/themes/mine', { choice }).then(r => r.data)
