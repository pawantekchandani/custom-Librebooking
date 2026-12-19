import { createContext, useCallback, useContext, useState, type FormEvent, type ReactNode } from 'react'
import { createBooking, deleteBooking, recordPayment, type Booking, type Hall, type Slot } from '../api'
import { canApprove, canBook, useSession } from '../auth'
import { useData } from '../data'
import { addDays, fmtLong, fmtMedium, fmtMoney, fmtTime, today } from '../dates'
import { Modal, StatusPill, holdState, useToast } from './ui'

export const EVENT_TYPES = [
  'Wedding Reception', 'Engagement', 'Sangeet', 'Mehendi', 'Birthday Party', 'Anniversary',
  'Corporate Lunch', 'Kitty Party', 'Baby Shower', 'Retirement Party', 'Other',
]
export const HOLD_DAYS = 3

type Open =
  | { kind: 'new'; hall: Hall; date: string; slot: Slot; guests?: number }
  | { kind: 'view'; booking: Booking }
  | null

const Ctx = createContext<{ openNew: (hall: Hall, date: string, slot: Slot, guests?: number) => void; openView: (b: Booking) => void }>({
  openNew: () => {},
  openView: () => {},
})

export function BookingDialogsProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<Open>(null)
  const openNew = useCallback((hall: Hall, date: string, slot: Slot, guests?: number) => setOpen({ kind: 'new', hall, date, slot, guests }), [])
  const openView = useCallback((booking: Booking) => setOpen({ kind: 'view', booking }), [])
  const close = useCallback(() => setOpen(null), [])
  return (
    <Ctx.Provider value={{ openNew, openView }}>
      {children}
      {open?.kind === 'new' && <NewBookingDialog {...open} onClose={close} />}
      {open?.kind === 'view' && <BookingDetailDialog booking={open.booking} onClose={close} />}
    </Ctx.Provider>
  )
}

export const useBookingDialogs = () => useContext(Ctx)

function NewBookingDialog({ hall, date, slot, guests: initialGuests, onClose }: { hall: Hall; date: string; slot: Slot; guests?: number; onClose: () => void }) {
  const session = useSession()
  const { refresh } = useData()
  const toast = useToast()
  const defaultHold = [addDays(today(), HOLD_DAYS), date].sort()[0]
  const [f, setF] = useState({
    customer: '', phone: '', guests: initialGuests ? String(initialGuests) : '', event: EVENT_TYPES[0],
    advance: '', holdUntil: defaultHold, notes: '',
  })
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setErr('') }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const guests = Number(f.guests)
    if (!f.customer.trim()) return setErr('Enter the customer name.')
    if (!/^[6-9]\d{9}$/.test(f.phone.replace(/\D/g, '').slice(-10))) return setErr('Enter a 10-digit mobile number.')
    if (!guests || guests < 1) return setErr('Enter the number of guests.')
    if (guests > hall.capacity) return setErr(`${hall.name} holds up to ${hall.capacity} guests.`)
    setBusy(true)
    try {
      await createBooking({
        hallId: hall.id, date, slot, customer: f.customer.trim(), phone: f.phone.replace(/\D/g, '').slice(-10),
        guests, event: f.event, advance: Number(f.advance || 0), holdUntil: f.holdUntil, notes: f.notes.trim(),
      }, session)
      await refresh()
      toast(Number(f.advance || 0) > 0 ? 'Booking confirmed. Advance recorded.' : 'Saved as tentative. Record the advance to confirm it.')
      onClose()
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Book ${hall.name}`}
      subtitle={`${fmtLong(date)} · ${slot.label} · ${fmtTime(slot.start)} – ${fmtTime(slot.end)}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn primary" type="submit" form="new-booking" disabled={busy}>
            {busy ? 'Saving…' : Number(f.advance || 0) > 0 ? 'Save as confirmed' : 'Save as tentative'}
          </button>
        </>
      }
    >
      <form id="new-booking" onSubmit={submit} style={{ display: 'contents' }}>
        <div className="grid-2">
          <div className="field"><label htmlFor="c">Customer name</label><input id="c" className="input" value={f.customer} onChange={set('customer')} placeholder="Rahul Sharma" autoFocus /></div>
          <div className="field"><label htmlFor="p">Mobile number</label><input id="p" className="input" value={f.phone} onChange={set('phone')} placeholder="98765 43210" inputMode="tel" /></div>
          <div className="field"><label htmlFor="g">Guests (max {hall.capacity})</label><input id="g" className="input" value={f.guests} onChange={set('guests')} inputMode="numeric" placeholder="150" /></div>
          <div className="field"><label htmlFor="e">Event</label><select id="e" className="input" value={f.event} onChange={set('event')}>{EVENT_TYPES.map((t) => <option key={t}>{t}</option>)}</select></div>
          <div className="field"><label htmlFor="a">Advance received (₹)</label><input id="a" className="input" value={f.advance} onChange={set('advance')} inputMode="numeric" placeholder="0" /></div>
          <div className="field"><label htmlFor="h">Hold until</label><input id="h" className="input" type="date" value={f.holdUntil} min={today()} max={date} onChange={set('holdUntil')} /></div>
        </div>
        <div className="field"><label htmlFor="n">Notes</label><textarea id="n" className="input" value={f.notes} onChange={set('notes')} placeholder="Decoration, menu, special requests" /></div>
        <p className="muted">No advance: the booking is tentative. With an advance: it is confirmed.</p>
        {err && <p className="error-text" role="alert">{err}</p>}
      </form>
    </Modal>
  )
}

function BookingDetailDialog({ booking: b, onClose }: { booking: Booking; onClose: () => void }) {
  const session = useSession()
  const { refresh } = useData()
  const toast = useToast()
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [paying, setPaying] = useState(false)
  const [amount, setAmount] = useState('')
  const hold = holdState(b)
  const approver = canApprove(session.role)
  const own = b.bookedById === session.userId
  const mayDelete = approver || (b.status === 'tentative' && own)
  const mayPay = b.status === 'tentative' && (approver || (canBook(session.role) && own))

  async function run(kind: 'pay' | 'delete') {
    setBusy(kind)
    setErr('')
    try {
      if (kind === 'pay') {
        const n = Number(amount)
        if (!n || n <= 0) { setBusy(''); return setErr('Enter the advance amount received.') }
        await recordPayment(b, n)
      } else await deleteBooking(b.ref)
      await refresh()
      toast(kind === 'pay' ? 'Advance recorded. Booking confirmed.' : b.status === 'tentative' ? 'Tentative booking released.' : 'Booking cancelled.')
      onClose()
    } catch (e) {
      setErr((e as Error).message)
      setBusy('')
    }
  }

  return (
    <Modal
      title={b.title}
      subtitle={`${b.hallName} · ${fmtMedium(b.date)} · ${fmtTime(b.start)} – ${fmtTime(b.end)}`}
      onClose={onClose}
      footer={
        paying ? (
          <>
            <input className="input" style={{ marginRight: 'auto', maxWidth: 220 }} value={amount} onChange={(e) => { setAmount(e.target.value); setErr('') }} inputMode="numeric" placeholder="Advance amount (₹)" autoFocus aria-label="Advance amount" />
            <button className="btn" onClick={() => setPaying(false)}>Back</button>
            <button className="btn primary" onClick={() => run('pay')} disabled={!!busy}>{busy === 'pay' ? 'Saving…' : 'Save and confirm'}</button>
          </>
        ) : confirmDelete ? (
          <>
            <span className="muted" style={{ marginRight: 'auto', alignSelf: 'center' }}>This frees the slot for other customers.</span>
            <button className="btn" onClick={() => setConfirmDelete(false)}>Keep it</button>
            <button className="btn danger" onClick={() => run('delete')} disabled={!!busy}>{busy === 'delete' ? 'Working…' : b.status === 'tentative' ? 'Yes, release' : 'Yes, cancel'}</button>
          </>
        ) : (
          <>
            {mayDelete && <button className="btn danger" onClick={() => setConfirmDelete(true)} style={{ marginRight: 'auto' }}>{b.status === 'tentative' ? 'Release hold' : 'Cancel booking'}</button>}
            <button className="btn" onClick={onClose}>Close</button>
            {mayPay && <button className="btn primary" onClick={() => setPaying(true)}>Record payment</button>}
          </>
        )
      }
    >
      <div className="toolbar">
        <StatusPill state={b.status} />
        {hold === 'today' && <span className="pill danger">Hold ends today</span>}
        {hold === 'expired' && <span className="pill danger">Hold expired</span>}
        {hold === 'ok' && <span className="pill tentative">Hold till {fmtMedium(b.holdUntil)}</span>}
      </div>
      <dl className="kv">
        <dt>Customer</dt><dd>{b.customer}</dd>
        <dt>Mobile</dt><dd>{b.phone ? <a href={`tel:${b.phone}`}>{b.phone}</a> : '—'}</dd>
        <dt>Event</dt><dd>{b.event || '—'}</dd>
        <dt>Guests</dt><dd>{b.guests || '—'}</dd>
        <dt>Advance</dt><dd>{b.advance ? fmtMoney(b.advance) : 'Not received'}</dd>
        <dt>Booked by</dt><dd>{b.bookedBy}</dd>
        {b.notes && (<><dt>Notes</dt><dd>{b.notes}</dd></>)}
      </dl>
      {err && <p className="error-text" role="alert">{err}</p>}
    </Modal>
  )
}
