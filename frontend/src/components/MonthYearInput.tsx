import { useEffect, useState } from 'react'
import { Select } from './ui'
import { cn, endOfMonth, MONTHS, monthYearOf } from '../lib/utils'

/** A can's "best by" date, entered the way it's printed on the can: a month and a year.
 *  The saved date is the last day of that month (as text, so no timezone can shift it).
 *  `onChange` fires once both are chosen, and with null when they're cleared. */
export default function MonthYearInput({ value, onChange, className, label = 'Best by', disabled }: {
  value?: string | null
  onChange: (iso: string | null) => void
  className?: string
  label?: string
  disabled?: boolean
}) {
  const current = monthYearOf(value)
  const [month, setMonth] = useState(current ? String(current.month) : '')
  const [year, setYear] = useState(current ? String(current.year) : '')

  // Follow the saved value when it changes from outside (another row saved, a reload)
  useEffect(() => {
    const c = monthYearOf(value)
    setMonth(c ? String(c.month) : '')
    setYear(c ? String(c.year) : '')
  }, [value])

  const thisYear = new Date().getFullYear()
  const years = Array.from({ length: 17 }, (_, i) => thisYear - 1 + i)
  if (current && !years.includes(current.year)) years.push(current.year)
  years.sort((a, b) => a - b)

  function change(nextMonth: string, nextYear: string) {
    setMonth(nextMonth); setYear(nextYear)
    if (nextMonth && nextYear) onChange(endOfMonth(Number(nextYear), Number(nextMonth)))
    else if (!nextMonth && !nextYear) onChange(null)
  }

  return (
    <div className={cn('flex gap-2', className)} role="group" aria-label={label}>
      <Select aria-label={`${label}: month`} value={month} disabled={disabled} className="min-w-0 flex-[3]"
        onChange={e => change(e.target.value, year)}>
        <option value="">Month</option>
        {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
      </Select>
      <Select aria-label={`${label}: year`} value={year} disabled={disabled} className="min-w-0 flex-[2]"
        onChange={e => change(month, e.target.value)}>
        <option value="">Year</option>
        {years.map(y => <option key={y} value={y}>{y}</option>)}
      </Select>
    </div>
  )
}
