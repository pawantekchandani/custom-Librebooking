import { useState } from 'react'
import { useBookingDialogs } from '../components/BookingDialogs'
import { StatusPill } from '../components/ui'
import { useData, WINDOW_DAYS } from '../data'
import { addDays, fmtMedium, fmtMoney, fmtStamp, fmtTime, today } from '../dates'

/** Every booking in a date range, with who created it, the payments and the last edit. */
export function Report() {
  const { bookings, loading } = useData()
  const { openView } = useBookingDialogs()
  const [from, setFrom] = useState(addDays(today(), -30))
  const [to, setTo] = useState(addDays(today(), 45))
  const [status, setStatus] = useState<'all' | 'confirmed' | 'tentative' | 'edited'>('all')
  const minDate = addDays(today(), -30)
  const maxDate = addDays(today(), WINDOW_DAYS)

  const inRange = bookings
    .filter((b) => b.date >= from && b.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.hallName.localeCompare(b.hallName))
  const shown = inRange.filter((b) => (status === 'all' ? true : status === 'edited' ? b.edits.length > 0 : b.status === status))
  const total = shown.reduce((a, b) => a + b.advance, 0)

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Booking report</h1>
          <p>Who created each booking, the advance payments, and every edit with its reason. Tap a row for full details.</p>
        </div>
      </div>
      <div className="card qc-search">
        <div className="field qc-date"><label htmlFor="rf">From</label><input id="rf" className="input" type="date" value={from} min={minDate} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></div>
        <div className="field qc-date"><label htmlFor="rt">To</label><input id="rt" className="input" type="date" value={to} min={from} max={maxDate} onChange={(e) => e.target.value && setTo(e.target.value)} /></div>
        <div className="seg">
          {(['all', 'confirmed', 'tentative', 'edited'] as const).map((s) => (
            <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)} style={{ textTransform: 'capitalize' }}>{s}</button>
          ))}
        </div>
        <div className="qc-count"><b style={{ fontSize: 22 }}>{shown.length}</b> <span className="muted">bookings · {fmtMoney(total)} advance</span></div>
      </div>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="report">
          <thead>
            <tr>
              <th>Date</th><th>Hall</th><th>Customer</th><th>Status</th><th>Advance</th><th>Created by</th><th>Last edit</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((b) => {
              const last = b.edits[b.edits.length - 1]
              return (
                <tr key={b.ref} className="clickable" onClick={() => openView(b)}>
                  <td data-label="Date">{fmtMedium(b.date)}<div className="sub">{fmtTime(b.start)} – {fmtTime(b.end)}</div></td>
                  <td data-label="Hall">{b.hallName}</td>
                  <td data-label="Customer">{b.customer}<div className="sub">{b.event}{b.guests ? ` · ${b.guests} guests` : ''}</div></td>
                  <td data-label="Status"><StatusPill state={b.status} /></td>
                  <td data-label="Advance">{b.advance ? fmtMoney(b.advance) : '—'}{b.payments.length > 1 && <div className="sub">{b.payments.length} payments</div>}</td>
                  <td data-label="Created by">{b.createdBy}{b.createdAt && <div className="sub">{fmtStamp(b.createdAt)}</div>}</td>
                  <td data-label="Last edit" className="wide">{last ? (<>{last.by}<div className="sub">{fmtStamp(last.at)} · {last.reason}</div>{b.edits.length > 1 && <div className="sub">{b.edits.length} edits</div>}</>) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!loading && shown.length === 0 && <div className="empty"><h3>No bookings</h3><p>Nothing matches this date range and filter.</p></div>}
      </div>
    </>
  )
}
