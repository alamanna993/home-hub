import type { ChorePart } from './api'

export const PARTS: ChorePart[] = ['morning', 'after_school', 'evening', 'anytime']
export const PART_LABEL: Record<ChorePart, string> = {
  morning: 'Morning', after_school: 'After school', evening: 'Evening', anytime: 'Anytime',
}

/** The part of the day it is now: morning until noon, after school until 5, then evening. */
export function partNow(d: Date): ChorePart {
  const h = d.getHours()
  return h < 12 ? 'morning' : h < 17 ? 'after_school' : 'evening'
}

export const coinWord = (n: number) => `${n} coin${n === 1 ? '' : 's'}`
