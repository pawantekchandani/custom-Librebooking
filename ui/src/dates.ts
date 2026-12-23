import { TZ } from './api'

// All dates are plain "YYYY-MM-DD" strings in IST, so no time-zone drift in the UI.

export function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date())
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function weekStart(date: string): string {
  const d = new Date(`${date}T12:00:00Z`)
  const dow = (d.getUTCDay() + 6) % 7 // Monday = 0
  return addDays(date, -dow)
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000)
}

const longWeekday = new Intl.DateTimeFormat('en-IN', { weekday: 'long', timeZone: 'UTC' })
const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' })

const at = (date: string) => new Date(`${date}T12:00:00Z`)
/** Every date on screen is MM/DD/YY: "2026-12-19" → "12/19/26". */
export const fmtShort = (date: string) => `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(2, 4)}`
export const fmtWeekday = (date: string) => weekday.format(at(date))
export const fmtMedium = (date: string) => `${fmtWeekday(date)}, ${fmtShort(date)}`
export const fmtLong = (date: string) => `${longWeekday.format(at(date))}, ${fmtShort(date)}`

export function fmtTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  const suffix = h >= 12 ? 'pm' : 'am'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return m ? `${h12}:${String(m).padStart(2, '0')} ${suffix}` : `${h12} ${suffix}`
}

export function fmtMoney(n: number): string {
  return `₹${n.toLocaleString('en-IN')}`
}

/** "YYYY-MM-DD HH:MM" → "12/19/26, 2:05 pm". */
export function fmtStamp(stamp: string): string {
  const [d, t] = stamp.split(' ')
  if (!d) return ''
  return t ? `${fmtShort(d)}, ${fmtTime(t)}` : fmtShort(d)
}

const instant = new Intl.DateTimeFormat('en-US', { day: '2-digit', month: '2-digit', year: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })

/** An ISO time (UTC) shown in India time, e.g. "12/19/26, 7:44 pm". */
export function fmtInstant(iso: string): string {
  return instant.format(new Date(iso)).replace(/\s?(AM|PM)$/, (m) => ' ' + m.trim().toLowerCase())
}
