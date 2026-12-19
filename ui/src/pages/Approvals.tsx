import { useState } from 'react'
import { confirmBooking, deleteBooking, type Booking } from '../api'
import { canApprove, useSession } from '../auth'
import { useBookingDialogs } from '../components/BookingDialogs'
import { holdState, StatusPill, useToast } from '../components/ui'
import { useData } from '../data'
import { daysBetween, fmtMedium, fmtMoney, fmtTime, today } from '../dates'

type Filter = 'all' | 'urgent' | 'advance'

export function Approvals() {
  const { bookings, refresh, loading } = useData()
  const { openView } = useBookingDialogs()
  const toast = useToast()
  const [filter, setFilter] = useState<Filter>('all')
  const [busy, setBusy] = useState('')
  const approver = canApprove(useSession().role)

  const pending = bookings
    .filter((b) => b.status === 'tentative' && b.date >= today())
    .sort((a, b) => (a.holdUntil || a.date).localeCompare(b.holdUntil || b.date) || a.date.localeCompare(b.date))
  const urgent = pending.filter((b) => ['today', 'expired'].includes(holdState(b)))
  const withAdvance = pending.filter((b) => b.advance > 0)
  const shown = filter === 'urgent' ? urgent : filter === 'advance' ? withAdvance : pending

  async function act(b: Booking, kind: 'confirm' | 'release') {
    setBusy(b.ref + kind)
    try {
      if (kind === 'confirm') await confirmBooking(b.ref)
      else await deleteBooking(b.ref)
      await refresh()
      toast(kind === 'confirm' ? `Confirmed: ${b.title}` : `Released: ${b.title}`)
    } catch (e) {
      toast((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p>{approver ? 'Tentative bookings waiting for you. Confirm after the advance, or release the hold.' : 'Tentative bookings waiting for a manager. View only.'}</p>
        </div>
        <div className="toolbar">
          <StatusPill state="tentative">{pending.length} tentative</StatusPill>
          {urgent.length > 0 && <span className="pill danger">{urgent.length} holds end today or expired</span>}
        </div>
      </div>

      <div className="seg" style={{ marginBottom: 18 }}>
        <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All ({pending.length})</button>
        <button className={filter === 'urgent' ? 'on' : ''} onClick={() => setFilter('urgent')}>Hold ending ({urgent.length})</button>
        <button className={filter === 'advance' ? 'on' : ''} onClick={() => setFilter('advance')}>Advance paid ({withAdvance.length})</button>
      </div>

      <div className="list">
        {shown.map((b) => {
          const hold = holdState(b)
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
                {hold === 'expired' && <span className="pill danger">Hold expired</span>}
                {hold === 'today' && <span className="pill danger">Hold ends today</span>}
                {hold === 'ok' && <span className="pill tentative">Hold till {fmtMedium(b.holdUntil)}</span>}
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
                  <button className="btn danger" onClick={() => act(b, 'release')} disabled={!!busy}>{busy === b.ref + 'release' ? 'Releasing…' : 'Release'}</button>
                  <button className="btn primary" onClick={() => act(b, 'confirm')} disabled={!!busy}>{busy === b.ref + 'confirm' ? 'Confirming…' : 'Confirm'}</button>
                </div>}
              </div>
            </div>
          )
        })}
        {!loading && shown.length === 0 && (
          <div className="card empty"><h3>Nothing waiting</h3><p>New tentative bookings from the front desk show up here.</p></div>
        )}
      </div>
    </>
  )
}
