import type { Booking, Hall, Slot } from '../api'
import { canBook, useSession } from '../auth'
import { useBookingDialogs } from '../components/BookingDialogs'
import { holdState, type CellState } from '../components/ui'
import { useData } from '../data'
import { fmtMedium, fmtTime, today } from '../dates'

export interface Cell {
  state: CellState
  booking?: Booking
  reason?: string
}

export function useCell() {
  const { find } = useData()
  return (hall: Hall, date: string, slot: Slot): Cell => {
    const booking = find(hall.id, date, slot)
    if (booking) return { state: booking.status, booking }
    if (hall.statusId !== '1') return { state: 'closed', reason: 'Hall closed' }
    if (date < today()) return { state: 'closed', reason: 'Past date' }
    return { state: 'free' }
  }
}

export function useOpenCell() {
  const { openNew, openView } = useBookingDialogs()
  const bookable = canBook(useSession().role)
  return (cell: Cell, hall: Hall, date: string, slot: Slot, guests?: number) => {
    if (cell.booking) openView(cell.booking)
    else if (cell.state === 'free' && bookable) openNew(hall, date, slot, guests)
  }
}

export function SlotTile({ hall, date, slot, guests }: { hall: Hall; date: string; slot: Slot; guests?: number }) {
  const cell = useCell()(hall, date, slot)
  const open = useOpenCell()
  const bookable = canBook(useSession().role)
  const b = cell.booking
  const hold = b ? holdState(b) : 'none'
  return (
    <button className={`tile ${cell.state}`} onClick={() => open(cell, hall, date, slot, guests)} disabled={cell.state === 'closed'}>
      <span className="t-top">{slot.label} · {fmtTime(slot.start)} – {fmtTime(slot.end)}</span>
      {b ? (
        <>
          <span className="t-main">{b.event || b.title}</span>
          <span className="t-sub">
            {b.customer} · {b.guests} guests
            {hold === 'today' && ' · hold ends today'}
            {hold === 'expired' && ' · hold expired'}
            {hold === 'ok' && ` · hold till ${fmtMedium(b.holdUntil)}`}
          </span>
        </>
      ) : (
        <span className="t-main">{cell.state === 'free' ? (bookable ? 'Free · tap to book' : 'Free') : cell.reason}</span>
      )}
    </button>
  )
}
