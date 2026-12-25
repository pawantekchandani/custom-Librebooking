import { canApprove, useSession } from '../auth'
import { useBookingDialogs } from '../components/BookingDialogs'
import { StatusPill } from '../components/ui'
import { useData } from '../data'
import { daysBetween, fmtMedium, fmtMoney, fmtTime, today } from '../dates'

export function Approvals() {
  const { bookings, loading } = useData()
  const { openView } = useBookingDialogs()
  const approver = canApprove(useSession().role)

  const pending = bookings
    .filter((b) => b.status === 'tentative' && b.date >= today())
    .sort((a, b) => a.date.localeCompare(b.date))

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p>{approver ? 'Tentative = no advance yet. Record the payment to confirm it.' : 'Tentative = no advance yet. View only.'}</p>
        </div>
        <div className="toolbar">
          <StatusPill state="tentative">{pending.length} tentative</StatusPill>
        </div>
      </div>

      <div className="list">
        {pending.map((b) => {
          const inDays = daysBetween(today(), b.date)
          return (
            <div key={b.ref} className="card">
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <button onClick={() => openView(b)} style={{ all: 'unset', cursor: 'pointer' }}>
                  <div className="big-name">{b.event || b.title} · {b.customer}</div>
                  <div className="muted" style={{ fontSize: 18, marginTop: 2 }}>
                    {b.hallName} · {fmtMedium(b.date)} · {fmtTime(b.start)} – {fmtTime(b.end)} · {b.guests} guests
                  </div>
                </button>
              </div>
              <div className="row" style={{ marginTop: 14, flexWrap: 'wrap' }}>
                <div className="toolbar muted" style={{ fontSize: 16 }}>
                  <span>Event in <b style={{ color: 'var(--text)' }}>{inDays === 0 ? 'today' : `${inDays} ${inDays === 1 ? 'day' : 'days'}`}</b></span>
                  <span>·</span>
                  <span>Advance <b style={{ color: b.advance ? 'var(--free-fg)' : 'var(--text)' }}>{b.advance ? fmtMoney(b.advance) : 'not received'}</b></span>
                  <span>·</span>
                  <span>Booked by {b.bookedBy}</span>
                  {b.phone && (<><span>·</span><a href={`tel:${b.phone}`}>{b.phone}</a></>)}
                </div>
                {approver && <div className="toolbar">
                  <button className="btn primary" onClick={() => openView(b)}>Record payment</button>
                </div>}
              </div>
            </div>
          )
        })}
        {!loading && pending.length === 0 && (
          <div className="card empty"><h3>Nothing waiting</h3><p>New tentative bookings from the front desk show up here.</p></div>
        )}
      </div>
    </>
  )
}
