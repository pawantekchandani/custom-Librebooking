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

const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { ...opts, timeZone: 'UTC' })
const long = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const medium = fmt({ weekday: 'short', day: 'numeric', month: 'short' })
const short = fmt({ day: 'numeric', month: 'short' })
const weekday = fmt({ weekday: 'short' })

const at = (date: string) => new Date(`${date}T12:00:00Z`)
export const fmtLong = (date: string) => long.format(at(date))
export const fmtMedium = (date: string) => medium.format(at(date))
export const fmtShort = (date: string) => short.format(at(date))
export const fmtWeekday = (date: string) => weekday.format(at(date))

export function fmtTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  const suffix = h >= 12 ? 'pm' : 'am'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return m ? `${h12}:${String(m).padStart(2, '0')} ${suffix}` : `${h12} ${suffix}`
}

export function fmtMoney(n: number): string {
  return `₹${n.toLocaleString('en-IN')}`
}

/** "YYYY-MM-DD HH:MM" → "19 Dec, 2:05 pm". */
export function fmtStamp(stamp: string): string {
  const [d, t] = stamp.split(' ')
  if (!d) return ''
  return t ? `${fmtShort(d)}, ${fmtTime(t)}` : fmtShort(d)
}

const instant = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })

/** An ISO time (UTC) shown in India time, e.g. "19 Dec 2026, 7:44 pm". */
export function fmtInstant(iso: string): string {
  return instant.format(new Date(iso)).replace(/\s?(AM|PM)$/, (m) => ' ' + m.trim().toLowerCase())
}
