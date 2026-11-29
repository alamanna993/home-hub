import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** The server sends UTC timestamps without a 'Z'; add it so every device reads the same moment. */
export function utcDate(dateStr: string) {
  return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(dateStr) ? dateStr : dateStr + 'Z')
}

export function timeAgo(dateStr: string) {
  const diff = Date.now() - utcDate(dateStr).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** The last day of a month ('2028-02-29') as text. `month` is 1-12. Built from numbers,
 *  never from a UTC Date, so no timezone can move it to another day. */
export function endOfMonth(year: number, month: number) {
  const day = new Date(year, month, 0).getDate()
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Year and month (1-12) of a 'YYYY-MM-DD' date, or null */
export function monthYearOf(iso?: string | null) {
  if (!iso) return null
  const [year, month] = iso.slice(0, 10).split('-').map(Number)
  return year && month ? { year, month } : null
}

/** "Mar 2028" from 'YYYY-MM-DD' */
export function monthYearLabel(iso: string) {
  const c = monthYearOf(iso)
  return c ? `${MONTHS[c.month - 1].slice(0, 3)} ${c.year}` : iso
}

/** How long until a date, in plain words: "in 9 weeks", "tomorrow", "past its date" */
export function daysLeftText(d: number) {
  if (d < 0) return 'past its date'
  if (d === 0) return 'today'
  if (d === 1) return 'tomorrow'
  if (d < 21) return `in ${d} days`
  if (d < 60) return `in ${Math.round(d / 7)} weeks`
  return `in ${Math.round(d / 30)} months`
}
