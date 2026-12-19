import type { Booking, Hall, Slot } from '../api'
import { useBookingDialogs } from '../components/BookingDialogs'
import { holdState, multiLabel, type CellState } from '../components/ui'
import { useData } from '../data'
import { fmtMedium, fmtTime, today } from '../dates'

export interface Cell {
  state: CellState
  booking?: Booking // the confirmed booking, else the oldest tentative one
  count: number // bookings in this slot
  reason?: string
}

export function useCell() {
  const { findAll } = useData()
  return (hall: Hall, date: string, slot: Slot): Cell => {
    const all = findAll(hall.id, date, slot)
    if (all.length) return { state: all[0].status, booking: all[0], count: all.length }
    if (hall.statusId !== '1') return { state: 'closed', reason: 'Hall closed', count: 0 }
    if (date < today()) return { state: 'closed', reason: 'Past date', count: 0 }
    return { state: 'free', count: 0 }
  }
}

export function useOpenCell() {
  const { openNew, openView, openSlot } = useBookingDialogs()
  return (cell: Cell, hall: Hall, date: string, slot: Slot, guests?: number) => {
    // A single confirmed booking opens directly. Tentative slots open the slot list, where another tentative booking can be added.
    if (cell.booking && cell.state === 'confirmed' && cell.count === 1) openView(cell.booking)
    else if (cell.booking) openSlot(hall, date, slot, guests)
    else if (cell.state === 'free') openNew(hall, date, slot, guests)
  }
}

export function SlotTile({ hall, date, slot, guests }: { hall: Hall; date: string; slot: Slot; guests?: number }) {
  const cell = useCell()(hall, date, slot)
  const open = useOpenCell()
  const b = cell.booking
  const hold = b ? holdState(b) : 'none'
  return (
    <button className={`tile ${cell.state}`} onClick={() => open(cell, hall, date, slot, guests)} disabled={cell.state === 'closed'}>
      <span className="t-top">{slot.label} · {fmtTime(slot.start)} – {fmtTime(slot.end)}</span>
      {cell.count > 1 && <span className="multi-badge">⚠ {multiLabel(cell.count)}</span>}
      {b ? (
        <>
          <span className="t-main">{cell.state === 'tentative' && cell.count > 1 ? `${cell.count} tentative bookings` : b.event || b.title}</span>
          <span className="t-sub">
            {cell.state === 'tentative' && cell.count > 1 ? `First: ${b.customer}` : `${b.customer} · ${b.guests} guests`}
            {cell.state === 'confirmed' && cell.count > 1 && ` · ${cell.count - 1} old ${cell.count === 2 ? 'hold' : 'holds'} to release`}
            {hold === 'today' && ' · hold ends today'}
            {hold === 'expired' && ' · hold expired'}
            {hold === 'ok' && ` · hold till ${fmtMedium(b.holdUntil)}`}
          </span>
        </>
      ) : (
        <span className="t-main">{cell.state === 'free' ? 'Free · tap to book' : cell.reason}</span>
      )}
    </button>
  )
}
