import { isAdmin, useSession } from '../auth'
import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_DECO, NO_DJ, PAY_MODES, getBookings, type Booking } from '../api'
import { useBookingDialogs } from '../components/BookingDialogs'
import { ReportExport } from '../components/ReportExport'
import { DateInput, StatusPill } from '../components/ui'
import { useData, WINDOW_DAYS } from '../data'
import { addDays, fmtMedium, fmtMoney, fmtStamp, fmtTime, today, weekStart } from '../dates'

/** Detailed booking report: date range, filters and group-by, with totals per group. */

type DateBasis = 'event' | 'created' | 'payment'
type GroupBy = 'none' | 'day' | 'week' | 'month' | 'hall' | 'slot' | 'status' | 'event' | 'createdBy' | 'paymentBy' | 'payMode'

const GROUPS: { id: GroupBy; label: string }[] = [
  { id: 'none', label: 'No grouping' },
  { id: 'day', label: 'Day' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'hall', label: 'Hall' },
  { id: 'slot', label: 'Slot' },
  { id: 'status', label: 'Status' },
  { id: 'event', label: 'Event type' },
  { id: 'createdBy', label: 'Created by' },
  { id: 'paymentBy', label: 'Advance received by' },
  { id: 'payMode', label: 'Payment mode' },
]

const monthFmt = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const fmtMonth = (d: string) => monthFmt.format(new Date(`${d.slice(0, 7)}-01T00:00:00Z`))

interface Filters {
  basis: DateBasis
  from: string
  to: string
  hall: string
  slot: string
  status: string
  event: string
  createdBy: string
  edited: string
  payment: string
  payMode: string
  dj: string
  deco: string
  search: string
}

const blank = (): Filters => ({
  basis: 'event', from: today(), to: addDays(today(), 44), hall: '', slot: '', status: '', event: '', createdBy: '', edited: '', payment: '', payMode: '', dj: '', deco: '', search: '',
})

const PRESETS: { label: string; range: () => [string, string] }[] = [
  { label: 'Today', range: () => [today(), today()] },
  { label: 'Next 7 days', range: () => [today(), addDays(today(), 6)] },
  { label: 'Next 30 days', range: () => [today(), addDays(today(), 29)] },
  { label: 'Next 45 days', range: () => [today(), addDays(today(), 44)] },
  { label: 'Last 7 days', range: () => [addDays(today(), -6), today()] },
  { label: 'Last 30 days', range: () => [addDays(today(), -29), today()] },
  { label: 'This month', range: () => { const m = today().slice(0, 7); const next = addDays(`${m}-28`, 4).slice(0, 7); return [`${m}-01`, addDays(`${next}-01`, -1)] } },
]

/** The dates a booking counts on, for the chosen date basis. */
function datesOf(b: Booking, basis: DateBasis): string[] {
  if (basis === 'event') return [b.date]
  if (basis === 'created') return b.createdAt ? [b.createdAt.slice(0, 10)] : []
  return b.payments.map((p) => p.date).filter(Boolean)
}

// Search looks at every booking, past and future, from this date to 3 years ahead.
const SEARCH_FROM = '2020-01-01'

/** All the text of a booking that search looks at. */
function searchText(b: Booking): string {
  return [
    b.customer, b.phone, ...b.otherPhones, b.title, b.event, b.notes, b.hallName, b.createdBy, b.ref,
    ...b.payments.map((p) => p.by), ...b.edits.flatMap((e) => [e.by, e.reason]),
  ].join(' ').toLowerCase()
}

/**
 * True when every word of the search is in the booking, in any order. A search that is only a number
 * (spaces and dashes allowed) is matched against the mobile number without its spaces.
 */
function matches(b: Booking, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const digits = q.replace(/[\s+-]/g, '')
  if (/^\d{3,}$/.test(digits) && [b.phone, ...b.otherPhones].some((p) => p.replace(/\D/g, '').includes(digits))) return true
  const text = searchText(b)
  return q.split(/\s+/).every((w) => text.includes(w))
}

export function Report() {
  const { bookings, halls, slots, loading } = useData()
  const { openView } = useBookingDialogs()
  const [f, setF] = useState<Filters>(blank)
  const [groupBy, setGroupBy] = useState<GroupBy>('none')
  // Only the admin sees money totals. Employees see the list without money.
  const showMoney = isAdmin(useSession().role)
  const [exporting, setExporting] = useState(false)
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF((x) => ({ ...x, [k]: v }))
  const minDate = addDays(today(), -30)
  const maxDate = addDays(today(), WINDOW_DAYS)

  const people = useMemo(() => [...new Set(bookings.map((b) => b.createdBy))].sort(), [bookings])
  const receivers = useMemo(() => [...new Set(bookings.flatMap((b) => b.payments.map((p) => p.by)).filter(Boolean))].sort(), [bookings])
  const events = useMemo(() => [...new Set(bookings.map((b) => b.event).filter(Boolean))].sort(), [bookings])

  // While searching, the date range is ignored and all bookings are searched.
  const searching = f.search.trim().length > 0
  const [allBookings, setAllBookings] = useState<Booking[] | null>(null)
  const [searchErr, setSearchErr] = useState('')
  useEffect(() => {
    if (!searching) return
    let live = true
    getBookings(SEARCH_FROM, addDays(today(), 3 * 365)).then(
      (all) => { if (live) { setAllBookings(all); setSearchErr('') } },
      (e) => { if (live) setSearchErr((e as Error).message) },
    )
    return () => { live = false }
  }, [searching, bookings])

  const shown = useMemo(() => {
    return (searching ? allBookings ?? bookings : bookings)
      .filter((b) => searching || datesOf(b, f.basis).some((d) => d >= f.from && d <= f.to))
      .filter((b) => !f.hall || b.hallId === f.hall)
      .filter((b) => !f.slot || b.start === f.slot)
      .filter((b) => !f.status || b.status === f.status)
      .filter((b) => !f.event || b.event === f.event)
      .filter((b) => !f.createdBy || b.createdBy === f.createdBy)
      .filter((b) => !f.edited || (f.edited === 'yes' ? b.edits.length > 0 : b.edits.length === 0))
      .filter((b) => !f.payment || (f.payment === 'none' ? b.payments.length === 0 : f.payment === 'many' ? b.payments.length > 1 : b.payments.some((p) => p.by === f.payment)))
      .filter((b) => !f.payMode || b.payments.some((p) => (p.mode || 'none') === f.payMode))
      .filter((b) => !f.dj || f.dj === (b.dj || 'no'))
      .filter((b) => !f.deco || f.deco === (b.deco || 'no'))
      .filter((b) => matches(b, f.search))
      .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.hallName.localeCompare(b.hallName))
  }, [bookings, allBookings, searching, f])

  const slotLabel = (start: string) => slots.find((s) => s.start === start)?.label ?? fmtTime(start)

  // Each booking goes to one group, except "Advance received by", where a booking can count under several people.
  const groups = useMemo(() => {
    const m = new Map<string, { label: string; rows: Booking[] }>()
    const add = (key: string, label: string, b: Booking) => {
      if (!m.has(key)) m.set(key, { label, rows: [] })
      m.get(key)!.rows.push(b)
    }
    for (const b of shown) {
      const d = datesOf(b, f.basis).find((x) => x >= f.from && x <= f.to) ?? b.date
      switch (groupBy) {
        case 'none': add('all', 'All bookings', b); break
        case 'day': add(d, fmtMedium(d), b); break
        case 'week': { const w = weekStart(d); add(w, `Week of ${fmtMedium(w)}`, b); break }
        case 'month': add(d.slice(0, 7), fmtMonth(d), b); break
        case 'hall': add(String(halls.findIndex((h) => h.id === b.hallId) + 100), b.hallName, b); break // keep the hall order
        case 'slot': add(b.start, slotLabel(b.start), b); break
        case 'status': add(b.status, b.status === 'confirmed' ? 'Confirmed' : 'Tentative', b); break
        case 'event': add(b.event || '—', b.event || 'No event type', b); break
        case 'createdBy': add(b.createdBy, b.createdBy, b); break
        case 'paymentBy': {
          const by = [...new Set(b.payments.map((p) => p.by || 'Not recorded'))]
          if (!by.length) add('~none', 'No advance yet', b)
          for (const p of by) add(p, p, b)
          break
        }
        case 'payMode': {
          const modes = [...new Set(b.payments.map((p) => p.mode || 'Mode not recorded'))]
          if (!modes.length) add('~none', 'No advance yet', b)
          for (const p of modes) add(p, p, b)
          break
        }
      }
    }
    const keys = [...m.keys()].sort()
    return keys.map((k) => m.get(k)!)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, groupBy, f.basis, f.from, f.to, slots, halls])

  // Advance in a group: for "Advance received by" and "Payment mode", only that group's payments count.
  const advanceOf = (rows: Booking[], label: string) =>
    groupBy === 'paymentBy'
      ? rows.reduce((a, b) => a + b.payments.filter((p) => (p.by || 'Not recorded') === label).reduce((x, p) => x + p.amount, 0), 0)
      : groupBy === 'payMode'
        ? rows.reduce((a, b) => a + b.payments.filter((p) => (p.mode || 'Mode not recorded') === label).reduce((x, p) => x + p.amount, 0), 0)
        : rows.reduce((a, b) => a + b.advance, 0)

  const totals = {
    count: shown.length,
    confirmed: shown.filter((b) => b.status === 'confirmed').length,
    tentative: shown.filter((b) => b.status === 'tentative').length,
    guests: shown.reduce((a, b) => a + b.guests, 0),
    advance: shown.reduce((a, b) => a + b.advance, 0),
    pending: shown.reduce((a, b) => a + b.pending, 0),
    tentativeBusiness: shown.filter((b) => b.status === 'tentative').reduce((a, b) => a + b.total, 0),
    payments: shown.reduce((a, b) => a + b.payments.length, 0),
    edited: shown.filter((b) => b.edits.length > 0).length,
  }

  const select = (id: keyof Filters, label: string, options: [string, string][], all = 'All') => (
    <div className="field">
      <label htmlFor={`rf-${id}`}>{label}</label>
      <select id={`rf-${id}`} className="input" value={f[id]} onChange={(e) => set(id, e.target.value as never)}>
        <option value="">{all}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  )

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Booking report</h1>
          <p>Filter bookings, group them, and see totals. Tap a booking for full details and edit history.</p>
        </div>
        {/* Only the admin can download the report. */}
        {showMoney && <button className="btn primary" onClick={() => setExporting(true)} disabled={shown.length === 0 || (searching && !allBookings)}>Download report</button>}
      </div>

      <div className="card report-search">
        <label htmlFor="rf-search">Search all bookings, any date</label>
        <input id="rf-search" className="input" type="search" value={f.search} onChange={(e) => set('search', e.target.value)} placeholder="Customer name, mobile number, or any word from the details" />
        {searching && (
          <p className="muted">
            {allBookings === null && !searchErr ? 'Searching all dates…' : `${shown.length} ${shown.length === 1 ? 'booking' : 'bookings'} found across all dates. The other filters below still apply.`}
          </p>
        )}
        {searchErr && <p className="error-text" role="alert">{searchErr}</p>}
      </div>

      <div className={`card report-filters${searching ? ' dates-off' : ''}`}>
        <div className="report-presets">
          {PRESETS.map((p) => {
            const [a, b] = p.range()
            return <button key={p.label} className={`btn small${f.from === a && f.to === b ? ' on' : ''}`} onClick={() => setF((x) => ({ ...x, from: a, to: b }))}>{p.label}</button>
          })}
        </div>
        <div className="report-grid">
          <div className="field">
            <label htmlFor="rf-basis">Date means</label>
            <select id="rf-basis" className="input" value={f.basis} onChange={(e) => set('basis', e.target.value as DateBasis)}>
              <option value="event">Event date</option>
              <option value="created">Date booking was made</option>
              <option value="payment">Date advance was received</option>
            </select>
          </div>
          <div className="field"><label htmlFor="rf-from">From</label><DateInput id="rf-from" value={f.from} min={minDate} max={f.to} onChange={(e) => e.target.value && set('from', e.target.value)} /></div>
          <div className="field"><label htmlFor="rf-to">To</label><DateInput id="rf-to" value={f.to} min={f.from} max={maxDate} onChange={(e) => e.target.value && set('to', e.target.value)} /></div>
          {select('hall', 'Hall', halls.map((h) => [h.id, h.name]))}
          {select('slot', 'Slot', slots.map((s) => [s.start, s.label]))}
          {select('status', 'Status', [['confirmed', 'Confirmed'], ['tentative', 'Tentative']])}
          {select('event', 'Event type', events.map((e) => [e, e]))}
          {select('createdBy', 'Created by', people.map((p) => [p, p]))}
          {select('dj', 'DJ', [['no', NO_DJ], ['Complimentary', 'Complimentary'], ['Separate', 'Separate']])}
          {select('deco', 'Decoration', [['no', DEFAULT_DECO], ['Complimentary', 'Complimentary'], ['Separate', 'Separate']])}
          {select('payment', 'Advance', [['none', 'No advance yet'], ['many', 'More than 1 payment'], ...receivers.map((r): [string, string] => [r, `Received by ${r}`])])}
          {select('payMode', 'Payment mode', [...PAY_MODES.map((m): [string, string] => [m, m]), ['none', 'Mode not recorded']])}
          {select('edited', 'Edited', [['yes', 'Edited'], ['no', 'Not edited']])}
          <div className="field">
            <label htmlFor="rf-group">Group by</label>
            <select id="rf-group" className="input" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
              {GROUPS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
            </select>
          </div>
        </div>
        <div className="row">
          <button className="btn small" onClick={() => { setF(blank()); setGroupBy('none') }}>Clear filters</button>
        </div>
      </div>

      <div className="grid-4 report-totals">
        <div className="stat"><div className="label">Bookings</div><div className="value">{totals.count}</div><div className="hint">{totals.confirmed} confirmed · {totals.tentative} tentative</div></div>
        {showMoney && <>
        <div className="stat"><div className="label">Advance received</div><div className="value">{fmtMoney(totals.advance)}</div><div className="hint">{totals.payments} payments</div></div>
        <div className="stat"><div className="label">Pending payment</div><div className="value">{fmtMoney(totals.pending)}</div><div className="hint">still to receive on confirmed bookings</div></div>
        <div className="stat"><div className="label">Tentative business</div><div className="value">{fmtMoney(totals.tentativeBusiness)}</div><div className="hint">quoted on {totals.tentative} tentative bookings</div></div>
        </>}
        <div className="stat"><div className="label">Guests</div><div className="value">{totals.guests.toLocaleString('en-IN')}</div><div className="hint">across these bookings</div></div>
        <div className="stat"><div className="label">Edited</div><div className="value">{totals.edited}</div><div className="hint">bookings with a change</div></div>
      </div>

      {groups.map((g) => (
        <div className="card report-group" key={g.label} style={{ padding: 0, overflowX: 'auto' }}>
          {groupBy !== 'none' && (
            <div className="report-group-head">
              <h3>{g.label}</h3>
              <span className="muted">
                {g.rows.length} bookings · {g.rows.filter((b) => b.status === 'confirmed').length} confirmed{showMoney && ` · ${fmtMoney(advanceOf(g.rows, g.label))} advance`}
                {showMoney && groupBy !== 'paymentBy' && groupBy !== 'payMode' && <> · {fmtMoney(g.rows.reduce((a, b) => a + b.pending, 0))} pending · {fmtMoney(g.rows.filter((b) => b.status === 'tentative').reduce((a, b) => a + b.total, 0))} tentative business</>}
              </span>
            </div>
          )}
          <table className="report">
            <thead>
              <tr><th>Date</th><th>Hall</th><th>Customer</th><th>Status</th>{showMoney && <><th>Total amount</th><th>Advance</th></>}<th>Created by</th><th>Last edit</th></tr>
            </thead>
            <tbody>
              {g.rows.map((b) => {
                const last = b.edits[b.edits.length - 1]
                return (
                  <tr key={b.ref} className="clickable" onClick={() => openView(b)}>
                    <td data-label="Date">{fmtMedium(b.date)}<div className="sub">{slotLabel(b.start)} · {fmtTime(b.start)} – {fmtTime(b.end)}</div></td>
                    <td data-label="Hall">{b.hallName}</td>
                    <td data-label="Customer">{b.customer}<div className="sub">{b.event}{b.guests ? ` · ${b.guests} guests` : ''}</div></td>
                    <td data-label="Status"><StatusPill state={b.status} /></td>
                    {showMoney && <><td data-label="Total amount">{b.undecided ? 'Not Decided' : b.total ? fmtMoney(b.total) : '—'}{b.djAmount > 0 && <div className="sub">{!b.undecided && 'incl. '}DJ {fmtMoney(b.djAmount)}</div>}{b.decoAmount > 0 && <div className="sub">{!b.undecided && 'incl. '}decoration {fmtMoney(b.decoAmount)}</div>}{b.pending > 0 && <div className="sub">Pending {fmtMoney(b.pending)}</div>}</td>
                    <td data-label="Advance">{b.advance ? fmtMoney(b.advance) : '—'}{b.payments.length > 1 && <div className="sub">{b.payments.length} payments</div>}</td></>}
                    <td data-label="Created by">{b.createdBy}{b.createdAt && <div className="sub">{fmtStamp(b.createdAt)}</div>}</td>
                    <td data-label="Last edit" className="wide">{last ? (<>{last.by}<div className="sub">{fmtStamp(last.at)} · {last.reason}</div>{b.edits.length > 1 && <div className="sub">{b.edits.length} edits</div>}</>) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ))}
      {!loading && shown.length === 0 && <div className="card empty"><h3>No bookings</h3><p>Nothing matches these dates and filters.</p></div>}
      {exporting && (
        <ReportExport
          rows={shown}
          period={searching ? `Search: ${f.search.trim()}` : `${{ event: 'Event date', created: 'Booking made', payment: 'Advance received' }[f.basis]}: ${fmtMedium(f.from)} to ${fmtMedium(f.to)}`}
          slotLabel={slotLabel}
          onClose={() => setExporting(false)}
        />
      )}
    </>
  )
}
