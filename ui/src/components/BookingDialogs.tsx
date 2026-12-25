import { Fragment, createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { DEFAULT_DECO, FILE_TYPES, MAX_PHONES, NO_DJ, PAY_MODES, addPayments, createBooking, deleteBooking, deleteFile, detailsOf, editBooking, fileError, getFiles, openFile, sendWhatsApp, uploadFile, type AddOnMode, type Booking, type BookingFile, type Hall, type PayMode, type Payment, type PricingMode, type Slot } from '../api'
import { canApprove, canEdit, useSession } from '../auth'
import { useData } from '../data'
import { addDays, fmtLong, fmtMedium, fmtMoney, fmtStamp, fmtTime, today } from '../dates'
import { BigAlert, DateInput, Modal, StatusPill, holdState, multiLabel, useToast } from './ui'

export const EVENT_TYPES = [
  'Wedding Reception', 'Engagement', 'Sangeet', 'Mehendi', 'Birthday Party', 'Anniversary',
  'Corporate Lunch', 'Kitty Party', 'Baby Shower', 'Retirement Party', 'Other',
]
export const HOLD_DAYS = 3

type Open =
  | { kind: 'new'; hall: Hall; date: string; slot: Slot; guests?: number }
  | { kind: 'view'; booking: Booking }
  | { kind: 'edit'; booking: Booking }
  | { kind: 'slot'; hall: Hall; date: string; slot: Slot; guests?: number }
  | null

const Ctx = createContext<{
  openNew: (hall: Hall, date: string, slot: Slot, guests?: number) => void
  openView: (b: Booking) => void
  openSlot: (hall: Hall, date: string, slot: Slot, guests?: number) => void
}>({
  openNew: () => {},
  openView: () => {},
  openSlot: () => {},
})

export function BookingDialogsProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<Open>(null)
  const openNew = useCallback((hall: Hall, date: string, slot: Slot, guests?: number) => setOpen({ kind: 'new', hall, date, slot, guests }), [])
  const openView = useCallback((booking: Booking) => setOpen({ kind: 'view', booking }), [])
  const openEdit = useCallback((booking: Booking) => setOpen({ kind: 'edit', booking }), [])
  const openSlot = useCallback((hall: Hall, date: string, slot: Slot, guests?: number) => setOpen({ kind: 'slot', hall, date, slot, guests }), [])
  const close = useCallback(() => setOpen(null), [])
  return (
    <Ctx.Provider value={{ openNew, openView, openSlot }}>
      {children}
      {open?.kind === 'new' && <NewBookingDialog {...open} onClose={close} />}
      {open?.kind === 'view' && <BookingDetailDialog booking={open.booking} onClose={close} onEdit={openEdit} />}
      {open?.kind === 'edit' && <EditBookingDialog booking={open.booking} onClose={close} />}
      {open?.kind === 'slot' && <SlotDialog {...open} onClose={close} onView={openView} onNew={openNew} />}
    </Ctx.Provider>
  )
}

export const useBookingDialogs = () => useContext(Ctx)

// ---------- Payment rows (shared by the new and edit forms) ----------

// "old" marks a payment saved before payment modes existed: it may stay without a mode.
interface PayRow { amount: string; date: string; by: string; mode: PayMode | ''; old?: boolean }

const emptyRow = (by: string): PayRow => ({ amount: '', date: today(), by, mode: '' })
const rowsOf = (payments: Payment[]): PayRow[] => payments.map((p) => ({ amount: String(p.amount), date: p.date, by: p.by, mode: p.mode, old: !p.mode }))
const rowsTotal = (rows: PayRow[]) => rows.reduce((a, r) => a + (Number(r.amount) || 0), 0)

/** Turns form rows into payments. Empty rows are skipped. Returns an error text when a row is wrong. */
function toPayments(rows: PayRow[]): Payment[] | string {
  const out: Payment[] = []
  for (const r of rows) {
    if (!r.amount.trim()) continue
    const amount = Number(r.amount)
    if (!Number.isInteger(amount) || amount <= 0) return 'Each advance amount must be a whole number above 0.'
    if (!r.date) return 'Enter the date each advance was received.'
    if (r.date > today()) return 'An advance date cannot be in the future.'
    if (!r.mode && !r.old) return 'Choose the payment mode (cash, UPI, bank transfer, card or cheque) for each payment.'
    out.push({ amount, date: r.date, by: r.by, mode: r.mode })
  }
  return out
}

/** Booking amount as typed: a whole number of rupees, or 0 when empty or wrong. */
const amountOf = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v) : 0)

/** The money part of a booking as typed in a form. */
interface AddOn { mode: AddOnMode | ''; amount: string }
interface Price { mode: PricingMode | ''; plate: string; dj: AddOn; deco: AddOn }
const priceOf = (b: Booking): Price => ({
  mode: b.pricing, plate: b.plate ? String(b.plate) : '',
  dj: { mode: b.dj, amount: b.djAmount ? String(b.djAmount) : '' }, deco: { mode: b.deco, amount: b.decoAmount ? String(b.decoAmount) : '' },
})
const newPrice: Price = { mode: 'Per person', plate: '', dj: { mode: '', amount: '' }, deco: { mode: '', amount: '' } }

/** The money fields to save, and the total. oldAmount is the hall amount of a booking made before pricing modes; it stays until a mode is chosen. */
function priced(p: Price, guests: string, oldAmount = 0) {
  const plate = p.mode === 'Per person' ? amountOf(p.plate) : 0
  const amount = p.mode === 'Per person' ? amountOf(guests) * plate : p.mode === '' ? oldAmount : 0
  const djAmount = p.dj.mode === 'Separate' ? amountOf(p.dj.amount) : 0
  const decoAmount = p.deco.mode === 'Separate' ? amountOf(p.deco.amount) : 0
  return {
    fields: { pricing: p.mode, plate, amount, dj: p.dj.mode, djAmount, deco: p.deco.mode, decoAmount },
    total: p.mode === 'Ala Carte' || !amount ? 0 : amount + djAmount + decoAmount, // 0 = not known
  }
}

/** Checks the pricing, the DJ and decoration costs and the advance total. Returns an error text or ''. */
function priceError(p: Price, total: number, advance: number): string {
  if (p.mode === 'Per person' && amountOf(p.plate) <= 0) return 'Enter the per plate cost.'
  if (p.mode === '' && !total) return 'Choose the pricing mode.'
  if (p.dj.mode === 'Separate' && amountOf(p.dj.amount) <= 0) return 'Enter the DJ cost.'
  if (p.deco.mode === 'Separate' && amountOf(p.deco.amount) <= 0) return 'Enter the decoration cost.'
  if (total > 0 && advance > total) return 'The advance received is more than the total amount.'
  return ''
}

const totalText = (b: Booking) => (b.undecided ? 'Not Decided' : b.total ? fmtMoney(b.total) : 'Not entered')
const addOnText = (mode: AddOnMode | '', amount: number, none: string) => (mode === 'Separate' ? `Separate · ${fmtMoney(amount)}` : mode || none)

/** Pricing mode, per plate cost, decoration, DJ, and the calculated total. */
function PriceFields({ id, price, onChange, guests, oldAmount = 0 }: { id: string; price: Price; onChange: (p: Price) => void; guests: string; oldAmount?: number }) {
  const { fields: x, total } = priced(price, guests, oldAmount)
  const cost = (key: string, label: string, value: string, set: (v: string) => void, placeholder: string) => (
    <div className="field"><label htmlFor={`${id}-${key}`}>{label}</label><input id={`${id}-${key}`} className="input" value={value} onChange={(e) => set(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder={placeholder} /></div>
  )
  const addOn = (key: 'dj' | 'deco', name: string, none: string, placeholder: string) => (
    <div className="grid-2">
      <div className="field">
        <label htmlFor={`${id}-${key}`}>{name}</label>
        <select id={`${id}-${key}`} className="input" value={price[key].mode} onChange={(e) => onChange({ ...price, [key]: { ...price[key], mode: e.target.value as AddOnMode | '' } })}>
          <option value="">{none}</option>
          <option>Complimentary</option>
          <option>Separate</option>
        </select>
      </div>
      {price[key].mode === 'Separate' && cost(`${key}-cost`, `${name} cost (₹)`, price[key].amount, (amount) => onChange({ ...price, [key]: { ...price[key], amount } }), placeholder)}
    </div>
  )
  const parts = [
    price.mode === 'Per person' ? `${amountOf(guests)} guests × ${fmtMoney(x.plate)}` : `Hall amount ${fmtMoney(x.amount)}`,
    x.decoAmount > 0 && `Decoration ${fmtMoney(x.decoAmount)}`, x.djAmount > 0 && `DJ ${fmtMoney(x.djAmount)}`,
  ].filter(Boolean)
  return (
    <>
      <div className="grid-2">
        <div className="field">
          <label htmlFor={`${id}-mode`}>Pricing mode</label>
          <select id={`${id}-mode`} className="input" value={price.mode} onChange={(e) => onChange({ ...price, mode: e.target.value as PricingMode | '' })}>
            {price.mode === '' && <option value="">Not selected</option>}
            <option>Per person</option>
            <option>Ala Carte</option>
          </select>
        </div>
        {price.mode === 'Per person' && cost('plate', 'Per plate cost (₹)', price.plate, (plate) => onChange({ ...price, plate }), '800')}
      </div>
      {addOn('deco', 'Decoration', DEFAULT_DECO, '20000')}
      {addOn('dj', 'DJ', NO_DJ, '15000')}
      <div className="total-box">
        <span>Total Amount</span>
        <output>{price.mode === 'Ala Carte' ? 'Not Decided' : total ? fmtMoney(total) : '—'}</output>
        {total > 0 && <span className="muted">{parts.join(' + ')}</span>}
      </div>
    </>
  )
}

/** Turns typed mobile numbers into 10-digit ones, main number first. Empty extra boxes are skipped. Returns an error text when one is wrong. */
function toPhones(typed: string[]): string[] | string {
  const out: string[] = []
  for (const [i, t] of typed.entries()) {
    if (i > 0 && !t.trim()) continue
    const phone = t.replace(/\D/g, '').slice(-10)
    if (!/^[6-9]\d{9}$/.test(phone)) return i === 0 ? 'Enter a 10-digit mobile number.' : `Mobile number ${i + 1}: enter a 10-digit number.`
    if (out.includes(phone)) return `The number ${phone} is entered twice.`
    out.push(phone)
  }
  return out
}

/** The customer's mobile numbers. All of them get the WhatsApp messages. */
function PhoneFields({ id, phones, setPhones }: { id: string; phones: string[]; setPhones: (p: string[]) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>Mobile number</label>
      {phones.map((p, i) => (
        <div className="phone-row" key={i}>
          <input id={i === 0 ? id : undefined} className="input" value={p} onChange={(e) => setPhones(phones.map((x, j) => (j === i ? e.target.value : x)))} placeholder="98765 43210" inputMode="tel" aria-label={i === 0 ? undefined : `Mobile number ${i + 1}`} />
          {i > 0 && <button type="button" className="btn ghost icon-btn" onClick={() => setPhones(phones.filter((_, j) => j !== i))} aria-label={`Remove mobile number ${i + 1}`}>×</button>}
        </div>
      ))}
      {phones.length < MAX_PHONES && <button type="button" className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setPhones([...phones, ''])}>+ Add number</button>}
      <span className="muted" style={{ fontSize: 13 }}>WhatsApp messages go to every number here (up to {MAX_PHONES}).</span>
    </div>
  )
}

/** Words in a text, for the notes limit. */
const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length
const MAX_NOTE_WORDS = 1000

/** A notes box with a hint and a word count. */
function NotesField({ id, label, hint, value, onChange, placeholder }: { id: string; label: string; hint: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const n = wordCount(value)
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={4} aria-describedby={`${id}-hint`} />
      <span id={`${id}-hint`} className="muted" style={{ fontSize: 13 }}>{hint}</span>
      <span className={n > MAX_NOTE_WORDS ? 'error-text' : 'muted'} style={{ fontSize: 13 }}>{n} / {MAX_NOTE_WORDS} words</span>
    </div>
  )
}

const fmtSize = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

/** Files chosen in a form, before they are uploaded. "Add files" can be used again to add more. */
function FilePicker({ files, setFiles, onError }: { files: File[]; setFiles: (f: File[]) => void; onError: (e: string) => void }) {
  const add = (list: FileList | null) => {
    const chosen = Array.from(list ?? [])
    const bad = chosen.map(fileError).find(Boolean)
    if (bad) onError(bad)
    setFiles([...files, ...chosen.filter((f) => !fileError(f))])
  }
  return (
    <div className="field">
      <label>Files <span className="muted">(quotation, ID proof, menu, photos · up to 10 MB each)</span></label>
      {files.map((f, i) => (
        <div className="file-row" key={i}>
          <span className="file-name">{f.name}</span><span className="muted">{fmtSize(f.size)}</span>
          <button type="button" className="btn ghost icon-btn small" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <label className="btn small" style={{ alignSelf: 'flex-start' }}>
        {files.length ? '+ Add more files' : '+ Add files'}
        <input type="file" multiple hidden accept={FILE_TYPES.map((t) => `.${t}`).join(',')} onChange={(e) => { add(e.target.files); e.target.value = '' }} />
      </label>
    </div>
  )
}

/** Uploads files one by one. Returns the names that failed. */
async function uploadAll(ref: string, files: File[]): Promise<string[]> {
  const failed: string[] = []
  for (const f of files) {
    try { await uploadFile(ref, f) } catch { failed.push(f.name) }
  }
  return failed
}

/** The files of a saved booking: open, add more, and (admin only) delete. */
function BookingFiles({ bookingRef }: { bookingRef: string }) {
  const session = useSession()
  const [files, setFiles] = useState<BookingFile[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { getFiles(bookingRef).then(setFiles).catch((e) => setErr((e as Error).message)) }, [bookingRef])
  const add = async (list: FileList | null) => {
    const chosen = Array.from(list ?? [])
    const bad = chosen.map(fileError).find(Boolean)
    setErr(bad ?? '')
    const ok = chosen.filter((f) => !fileError(f))
    if (!ok.length) return
    setBusy(true)
    const failed = await uploadAll(bookingRef, ok)
    if (failed.length) setErr(`Could not upload: ${failed.join(', ')}.`)
    setFiles(await getFiles(bookingRef).catch(() => files))
    setBusy(false)
  }
  const remove = async (f: BookingFile) => {
    if (!window.confirm(`Delete ${f.name}? This cannot be undone.`)) return
    try { setFiles(await deleteFile(bookingRef, f.id)) } catch (e) { setErr((e as Error).message) }
  }
  return (
    <section className="detail-block">
      <div className="pay-head"><h3>Files</h3>
        <label className="btn small" aria-disabled={busy}>
          {busy ? 'Uploading…' : '+ Add files'}
          <input type="file" multiple hidden disabled={busy} accept={FILE_TYPES.map((t) => `.${t}`).join(',')} onChange={(e) => { add(e.target.files); e.target.value = '' }} />
        </label>
      </div>
      {files === null && !err && <p className="muted">Loading files…</p>}
      {files?.length === 0 && <p className="muted">No files attached.</p>}
      {files?.map((f) => (
        <div className="file-row" key={f.id}>
          <button type="button" className="link file-name" onClick={() => openFile(bookingRef, f).catch((e) => setErr((e as Error).message))}>{f.name}</button>
          <span className="muted">{fmtSize(f.size)} · {f.uploadedBy} · {fmtStamp(f.uploadedAt.slice(0, 16))}</span>
          {session.role === 'admin' && <button type="button" className="btn ghost icon-btn small" aria-label={`Delete ${f.name}`} onClick={() => remove(f)}>×</button>}
        </div>
      ))}
      {err && <p className="error-text" role="alert">{err}</p>}
    </section>
  )
}

function PaymentRows({ rows, setRows, by, amount, label = 'Advance received', paid = 0 }: { rows: PayRow[]; setRows: (r: PayRow[]) => void; by: string; amount: number; label?: string; paid?: number }) {
  const update = (i: number, k: 'amount' | 'date' | 'mode', v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: k === 'amount' ? v.replace(/\D/g, '') : v } : r)))
  const total = rowsTotal(rows)
  return (
    <div className="pay-rows">
      <div className="pay-head">
        <label>{label}</label>
        <span className="muted">
          Total <b className={total > 0 ? 'pos' : ''}>{fmtMoney(total)}</b>
          {amount > 0 && total > 0 && <> · Pending <b>{fmtMoney(Math.max(amount - paid - total, 0))}</b></>}
        </span>
      </div>
      {rows.map((r, i) => (
        <div className="pay-row" key={i}>
          <input className="input" value={r.amount} onChange={(e) => update(i, 'amount', e.target.value)} inputMode="numeric" placeholder="Amount (₹)" aria-label={`Advance ${i + 1} amount`} />
          <DateInput value={r.date} max={today()} onChange={(e) => update(i, 'date', e.target.value)} aria-label={`Advance ${i + 1} date`} />
          <select className="input" value={r.mode} onChange={(e) => update(i, 'mode', e.target.value)} aria-label={`Advance ${i + 1} mode`}>
            <option value="">{r.old ? 'Mode not recorded' : 'Mode…'}</option>
            {PAY_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <button type="button" className="btn ghost icon-btn" onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : [emptyRow(by)])} aria-label={`Remove advance ${i + 1}`}>×</button>
        </div>
      ))}
      <button type="button" className="btn small" onClick={() => setRows([...rows, emptyRow(by)])}>+ Add another part</button>
    </div>
  )
}

/** Sends the booking again, by hand, to the customer and all staff. */
function WhatsAppSend({ bookingRef }: { bookingRef: string }) {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const [err, setErr] = useState('')
  const send = async () => {
    if (!window.confirm('Send this booking on WhatsApp to all customer numbers and all staff?')) return
    setBusy(true)
    setDone('')
    setErr('')
    try {
      const results = await sendWhatsApp(bookingRef)
      const names = (ok: boolean) => results.filter((r) => r.sent === ok).map((r) => r.name).join(', ')
      if (names(true)) setDone(`Sent to: ${names(true)}.`)
      if (names(false)) setErr(`Not sent to: ${names(false)}.`)
    } catch (e) {
      setErr((e as Error).message)
    }
    setBusy(false)
  }
  return (
    <section className="detail-block">
      <div className="pay-head"><h3>WhatsApp</h3>
        <button type="button" className="btn small" onClick={send} disabled={busy}>{busy ? 'Sending…' : 'Send on WhatsApp'}</button>
      </div>
      {done && <p className="muted" role="status">{done}</p>}
      {err && <p className="error-text" role="alert">{err}</p>}
    </section>
  )
}

// ---------- New booking ----------

function NewBookingDialog({ hall, date, slot, guests: initialGuests, onClose }: { hall: Hall; date: string; slot: Slot; guests?: number; onClose: () => void }) {
  const session = useSession()
  const { refresh, findAll } = useData()
  const toast = useToast()
  // Bookings already in this slot when the form opened (the list refreshes after saving).
  const [others] = useState(() => findAll(hall.id, date, slot))
  const defaultHold = [addDays(today(), HOLD_DAYS), date].sort()[0]
  const [f, setF] = useState({
    customer: '', guests: initialGuests ? String(initialGuests) : '', event: EVENT_TYPES[0], holdUntil: defaultHold, notes: '', privateNotes: '',
  })
  const [phones, setPhones] = useState([''])
  const [rows, setRows] = useState<PayRow[]>([emptyRow(session.name)])
  const [price, setPrice] = useState<Price>(newPrice)
  const money = priced(price, f.guests)
  const [files, setFiles] = useState<File[]>([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  // A slot that already has bookings: the user confirms the double booking before saving, and sees a warning after.
  const [askDouble, setAskDouble] = useState(false)
  const [saved, setSaved] = useState<'tentative' | 'confirmed' | null>(null)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setErr(''); setAskDouble(false) }
  const total = rowsTotal(rows)
  const othersList = others.map((b) => `${b.customer} (${b.event}, total: ${totalText(b)}, by ${b.createdBy})`)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const guests = Number(f.guests)
    if (!f.customer.trim()) return setErr('Enter the customer name.')
    const numbers = toPhones(phones)
    if (typeof numbers === 'string') return setErr(numbers)
    if (!guests || guests < 1) return setErr('Enter the number of guests.')
    if (guests > hall.capacity) return setErr(`${hall.name} holds up to ${hall.capacity} guests.`)
    const payments = toPayments(rows)
    if (typeof payments === 'string') return setErr(payments)
    const bad = priceError(price, money.total, rowsTotal(rows))
    if (bad) return setErr(bad)
    if (wordCount(f.notes) > MAX_NOTE_WORDS) return setErr(`Notes can have at most ${MAX_NOTE_WORDS} words.`)
    if (wordCount(f.privateNotes) > MAX_NOTE_WORDS) return setErr(`Internal/Private notes can have at most ${MAX_NOTE_WORDS} words.`)
    if (others.length && !askDouble) return setAskDouble(true)
    setBusy(true)
    try {
      const { referenceNumber } = await createBooking({
        hallId: hall.id, date, slot, customer: f.customer.trim(), phone: numbers[0], otherPhones: numbers.slice(1),
        guests, event: f.event, ...money.fields, payments, holdUntil: f.holdUntil, notes: f.notes.trim(), privateNotes: f.privateNotes.trim(),
      }, session, files.length > 0)
      const failed = referenceNumber ? await uploadAll(referenceNumber, files) : files.map((x) => x.name)
      if (failed.length) window.alert(`The booking is saved, but these files did not upload: ${failed.join(', ')}. Open the booking and add them again.`)
      if (referenceNumber && files.length) await sendWhatsApp(referenceNumber).catch(() => window.alert('The booking is saved, but the WhatsApp message was not sent. Open the booking and press "Send on WhatsApp".'))
      await refresh()
      if (others.length) { setSaved(payments.length ? 'confirmed' : 'tentative'); setBusy(false); return }
      toast(payments.length ? 'Booking confirmed. Advance recorded.' : 'Saved as tentative. Record the advance to confirm it.')
      onClose()
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }

  if (saved) {
    const n = others.length + 1
    return (
      <Modal title={`${hall.name} is now ${multiLabel(n).toLowerCase()}`} subtitle={`${fmtLong(date)} · ${slot.label} · ${fmtTime(slot.start)} – ${fmtTime(slot.end)}`} onClose={onClose}
        footer={<button className="btn primary" onClick={onClose}>OK, understood</button>}>
        <BigAlert title={`${multiLabel(n).toUpperCase()}: ${n} bookings in this slot`}>
          <p>{saved === 'confirmed'
            ? `Your booking for ${f.customer.trim()} is confirmed. Tell the other ${others.length === 1 ? 'customer' : 'customers'} below that the slot is gone. The admin must release ${others.length === 1 ? 'that hold' : 'those holds'}.`
            : `Your booking for ${f.customer.trim()} is saved as tentative. The first customer to pay the advance gets the slot. Tell every customer below that the slot is not final.`}</p>
          <ul>{othersList.map((t) => <li key={t}>{t}</li>)}<li><b>{f.customer.trim()} (new)</b></li></ul>
        </BigAlert>
      </Modal>
    )
  }

  return (
    <Modal
      title={`Book ${hall.name}`}
      subtitle={`${fmtLong(date)} · ${slot.label} · ${fmtTime(slot.start)} – ${fmtTime(slot.end)}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className={askDouble ? 'btn danger-solid' : 'btn primary'} type="submit" form="new-booking" disabled={busy}>
            {busy ? 'Saving…' : askDouble ? 'Yes, save anyway' : total > 0 ? 'Save as confirmed' : 'Save as tentative'}
          </button>
        </>
      }
    >
      <form id="new-booking" onSubmit={submit} noValidate style={{ display: 'contents' }}>
        {others.length > 0 && (
          <BigAlert title={`This slot is already booked. Saving will make it ${multiLabel(others.length + 1).toUpperCase()}.`}>
            <ul>{othersList.map((t) => <li key={t}>{t}</li>)}</ul>
          </BigAlert>
        )}
        <div className="grid-2">
          <div className="field"><label htmlFor="c">Customer name</label><input id="c" className="input" value={f.customer} onChange={set('customer')} placeholder="Rahul Sharma" autoFocus /></div>
          <PhoneFields id="p" phones={phones} setPhones={(p) => { setPhones(p); setErr(''); setAskDouble(false) }} />
          <div className="field"><label htmlFor="g">Guests (max {hall.capacity})</label><input id="g" className="input" value={f.guests} onChange={set('guests')} inputMode="numeric" placeholder="150" /></div>
          <div className="field"><label htmlFor="e">Event</label><select id="e" className="input" value={f.event} onChange={set('event')}>{EVENT_TYPES.map((t) => <option key={t}>{t}</option>)}</select></div>
          <div className="field"><label htmlFor="h">Hold until (if no advance)</label><DateInput id="h" value={f.holdUntil} min={today()} max={date} onChange={set('holdUntil')} /></div>
        </div>
        <PriceFields id="new" price={price} onChange={(p) => { setPrice(p); setErr(''); setAskDouble(false) }} guests={f.guests} />
        <PaymentRows rows={rows} setRows={(r) => { setRows(r); setErr('') }} by={session.name} amount={money.total} />
        <NotesField id="n" label="Customer Notes" hint="The customer will see this on WhatsApp." placeholder="Ye wala text customer ke pass whatsapp mei jayega." value={f.notes} onChange={(v) => { setF({ ...f, notes: v }); setErr('') }} />
        <NotesField id="pn" label="Internal/Private notes" hint="Only staff can see this. It is not sent to the customer." placeholder="Is field mei jo content likhenge wo private rahega." value={f.privateNotes} onChange={(v) => { setF({ ...f, privateNotes: v }); setErr('') }} />
        <FilePicker files={files} setFiles={setFiles} onError={setErr} />
        <p className="muted">No advance: the booking is tentative. With an advance: it is confirmed.</p>
        {err && <p className="error-text" role="alert">{err}</p>}
        {askDouble && (
          <BigAlert title={`Are you sure? The slot will be ${multiLabel(others.length + 1).toUpperCase()}.`}>
            <p>{others.length} {others.length === 1 ? 'customer already has' : 'customers already have'} this slot. Press the red button "Yes, save anyway" to save, or Cancel.</p>
          </BigAlert>
        )}
      </form>
    </Modal>
  )
}

// ---------- Booking detail ----------

function BookingDetailDialog({ booking: b, onClose, onEdit }: { booking: Booking; onClose: () => void; onEdit: (b: Booking) => void }) {
  const session = useSession()
  const { refresh } = useData()
  const toast = useToast()
  const [mode, setMode] = useState<'view' | 'pay' | 'delete'>('view')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [pay, setPay] = useState<PayRow[]>([emptyRow(session.name)])
  const hold = holdState(b)
  const approver = canApprove(session.role)
  const own = b.bookedById === session.userId
  // Only the admin cancels a confirmed booking or releases a tentative one.
  const mayDelete = session.role === 'admin'
  const mayPay = approver || own
  const mayEdit = canEdit(session.role)

  async function run(kind: 'pay' | 'delete') {
    setErr('')
    let payment: Payment[] | undefined
    if (kind === 'pay') {
      const p = toPayments(pay)
      if (typeof p === 'string') return setErr(p)
      if (!p.length) return setErr('Enter the advance amount received.')
      payment = p
      if (b.total > 0 && b.advance + rowsTotal(pay) > b.total) return setErr(`The advance would be more than the total amount of ${fmtMoney(b.total)}.`)
    }
    setBusy(true)
    try {
      if (payment) await addPayments(b, payment)
      else await deleteBooking(b.ref)
      await refresh()
      toast(payment ? (b.status === 'tentative' ? 'Advance recorded. Booking confirmed.' : 'Payment added.') : b.status === 'tentative' ? 'Tentative booking released.' : 'Booking cancelled.')
      onClose()
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }

  const footer =
    mode === 'pay' ? (
      <>
        <button className="btn" onClick={() => { setMode('view'); setErr('') }}>Back</button>
        <button className="btn primary" onClick={() => run('pay')} disabled={busy}>{busy ? 'Saving…' : 'Save payment'}</button>
      </>
    ) : mode === 'delete' ? (
      <>
        <span className="muted" style={{ marginRight: 'auto', alignSelf: 'center' }}>This frees the slot for other customers.</span>
        <button className="btn" onClick={() => setMode('view')}>Keep it</button>
        <button className="btn danger" onClick={() => run('delete')} disabled={busy}>{busy ? 'Working…' : b.status === 'tentative' ? 'Yes, release' : 'Yes, cancel'}</button>
      </>
    ) : (
      <>
        {mayDelete && <button className="btn danger" onClick={() => setMode('delete')} style={{ marginRight: 'auto' }}>{b.status === 'tentative' ? 'Release hold' : 'Cancel booking'}</button>}
        {mayEdit && <button className="btn" onClick={() => onEdit(b)}>Edit</button>}
        {mayPay && <button className="btn primary" onClick={() => setMode('pay')}>{b.status === 'tentative' ? 'Record payment' : 'Add payment'}</button>}
        {!mayPay && !mayEdit && <button className="btn" onClick={onClose}>Close</button>}
      </>
    )

  return (
    <Modal title={b.title} subtitle={`${b.hallName} · ${fmtMedium(b.date)} · ${fmtTime(b.start)} – ${fmtTime(b.end)}`} onClose={onClose} footer={footer}>
      <div className="toolbar">
        <StatusPill state={b.status} />
        {hold === 'today' && <span className="pill danger">Hold ends today</span>}
        {hold === 'expired' && <span className="pill danger">Hold expired</span>}
        {hold === 'ok' && <span className="pill tentative">Hold till {fmtMedium(b.holdUntil)}</span>}
      </div>
      <dl className="kv">
        <dt>Customer</dt><dd>{b.customer}</dd>
        <dt>Mobile</dt><dd>{b.phone ? [b.phone, ...b.otherPhones].map((p, i) => <Fragment key={p}>{i > 0 && ', '}<a href={`tel:${p}`}>{p}</a></Fragment>) : '—'}</dd>
        <dt>Event</dt><dd>{b.event || '—'}</dd>
        <dt>Guests</dt><dd>{b.guests || '—'}</dd>
        {b.pricing ? (<><dt>Pricing mode</dt><dd>{b.pricing}</dd></>) : (<><dt>Hall amount</dt><dd>{b.amount ? fmtMoney(b.amount) : 'Not entered'}</dd></>)}
        {b.plate > 0 && (<><dt>Per plate cost</dt><dd>{fmtMoney(b.plate)}</dd></>)}
        <dt>Decoration</dt><dd>{addOnText(b.deco, b.decoAmount, DEFAULT_DECO)}</dd>
        <dt>DJ</dt><dd>{addOnText(b.dj, b.djAmount, NO_DJ)}</dd>
        <dt>Total Amount</dt><dd><b>{totalText(b)}</b></dd>
        {b.status === 'confirmed' && b.total > 0 && (<><dt>Pending payment</dt><dd><b>{fmtMoney(b.pending)}</b></dd></>)}
        <dt>Created by</dt><dd>{b.createdBy}{b.createdAt && <span className="muted"> · {fmtStamp(b.createdAt)}</span>}</dd>
        {b.notes && (<><dt>Customer Notes</dt><dd>{b.notes}</dd></>)}
        {b.privateNotes && (<><dt>Internal/Private notes</dt><dd>{b.privateNotes}</dd></>)}
      </dl>

      <section className="detail-block">
        <div className="pay-head"><h3>Advance payments</h3><span className="muted">Total <b className={b.advance > 0 ? 'pos' : ''}>{fmtMoney(b.advance)}</b>{b.total > 0 && b.advance > 0 && <> · Pending <b>{fmtMoney(b.pending)}</b></>}</span></div>
        {b.payments.length === 0 && <p className="muted">No advance yet. The booking stays tentative until one is recorded.</p>}
        {b.payments.map((p, i) => (
          <div className="log-row" key={i}>
            <span>{p.date ? fmtMedium(p.date) : 'Date not recorded'}</span>
            <b>{fmtMoney(p.amount)}</b>
            <span>{p.mode || <span className="muted">Mode not recorded</span>}</span>
            <span className="muted">{p.by ? `by ${p.by}` : ''}</span>
          </div>
        ))}
        {mode === 'pay' && (
          <div style={{ marginTop: 8 }}>
            <PaymentRows rows={pay} setRows={(r) => { setPay(r); setErr('') }} by={session.name} amount={b.total} paid={b.advance} label="New payment" />
          </div>
        )}
      </section>

      <BookingFiles bookingRef={b.ref} />

      <WhatsAppSend bookingRef={b.ref} />

      <section className="detail-block">
        <h3>Edit history</h3>
        {b.edits.length === 0 && <p className="muted">Not edited.</p>}
        {[...b.edits].reverse().map((e, i) => (
          <div className="log-row edit" key={i}>
            <span><b>{e.by}</b> <span className="muted">· {fmtStamp(e.at)}</span></span>
            <span>Reason: {e.reason}</span>
          </div>
        ))}
      </section>
      {err && <p className="error-text" role="alert">{err}</p>}
    </Modal>
  )
}

// ---------- Edit booking (supervisors and admin) ----------

function EditBookingDialog({ booking: b, onClose }: { booking: Booking; onClose: () => void }) {
  const session = useSession()
  const { activeHalls, halls, slots, refresh } = useData()
  const toast = useToast()
  const [f, setF] = useState({
    hallId: b.hallId, date: b.date, start: b.start, customer: b.customer, guests: String(b.guests || ''),
    event: b.event, holdUntil: b.holdUntil, notes: b.notes, privateNotes: b.privateNotes, reason: '',
  })
  const [phones, setPhones] = useState([b.phone, ...b.otherPhones])
  const [rows, setRows] = useState<PayRow[]>(b.payments.length ? rowsOf(b.payments) : [emptyRow(session.name)])
  const [price, setPrice] = useState<Price>(() => priceOf(b))
  const oldAmount = b.pricing ? 0 : b.amount
  const money = priced(price, f.guests, oldAmount)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setErr('') }
  const hallList = activeHalls.some((h) => h.id === b.hallId) ? activeHalls : [...activeHalls, ...halls.filter((h) => h.id === b.hallId)]
  const hall = hallList.find((h) => h.id === f.hallId)
  const slot = slots.find((s) => s.start === f.start)
  const events = EVENT_TYPES.includes(b.event) || !b.event ? EVENT_TYPES : [b.event, ...EVENT_TYPES]

  async function submit(e: FormEvent) {
    e.preventDefault()
    const guests = Number(f.guests)
    if (!hall || !slot) return setErr('Pick a hall and a slot.')
    if (!f.date) return setErr('Pick the event date.')
    if (!f.customer.trim()) return setErr('Enter the customer name.')
    const numbers = toPhones(phones)
    if (typeof numbers === 'string') return setErr(numbers)
    if (!guests || guests < 1) return setErr('Enter the number of guests.')
    if (guests > hall.capacity) return setErr(`${hall.name} holds up to ${hall.capacity} guests.`)
    const payments = toPayments(rows)
    if (typeof payments === 'string') return setErr(payments)
    const bad = priceError(price, money.total, rowsTotal(rows))
    if (bad) return setErr(bad)
    if (wordCount(f.notes) > MAX_NOTE_WORDS) return setErr(`Notes can have at most ${MAX_NOTE_WORDS} words.`)
    if (wordCount(f.privateNotes) > MAX_NOTE_WORDS) return setErr(`Internal/Private notes can have at most ${MAX_NOTE_WORDS} words.`)
    if (f.reason.trim().length < 5) return setErr('Write the reason for this edit.')
    setBusy(true)
    try {
      await editBooking(
        b,
        { hallId: hall.id, date: f.date, start: slot.start, end: slot.end },
        { ...detailsOf(b), customer: f.customer.trim(), phone: numbers[0], otherPhones: numbers.slice(1), guests, event: f.event, ...money.fields, payments, holdUntil: f.holdUntil, notes: f.notes.trim(), privateNotes: f.privateNotes.trim() },
        session.name,
        f.reason.trim(),
      )
      await refresh()
      toast('Booking updated. The edit and reason are saved in its history.')
      onClose()
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Edit: ${b.title}`}
      subtitle={`Created by ${b.createdBy}${b.createdAt ? ` · ${fmtStamp(b.createdAt)}` : ''}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn primary" type="submit" form="edit-booking" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </>
      }
    >
      <form id="edit-booking" onSubmit={submit} noValidate style={{ display: 'contents' }}>
        <div className="grid-2">
          <div className="field"><label htmlFor="eh">Hall</label><select id="eh" className="input" value={f.hallId} onChange={set('hallId')}>{hallList.map((h) => <option key={h.id} value={h.id}>{h.name} ({h.capacity})</option>)}</select></div>
          <div className="field"><label htmlFor="ed">Event date</label><DateInput id="ed" value={f.date} onChange={set('date')} /></div>
          <div className="field"><label htmlFor="es">Slot</label><select id="es" className="input" value={f.start} onChange={set('start')}>{slots.map((s) => <option key={s.start} value={s.start}>{s.label} · {fmtTime(s.start)} – {fmtTime(s.end)}</option>)}</select></div>
          <div className="field"><label htmlFor="ee">Event</label><select id="ee" className="input" value={f.event} onChange={set('event')}>{events.map((t) => <option key={t}>{t}</option>)}</select></div>
          <div className="field"><label htmlFor="ec">Customer name</label><input id="ec" className="input" value={f.customer} onChange={set('customer')} /></div>
          <PhoneFields id="ep" phones={phones} setPhones={(p) => { setPhones(p); setErr('') }} />
          <div className="field"><label htmlFor="eg">Guests{hall ? ` (max ${hall.capacity})` : ''}</label><input id="eg" className="input" value={f.guests} onChange={set('guests')} inputMode="numeric" /></div>
          <div className="field"><label htmlFor="eo">Hold until (if no advance)</label><DateInput id="eo" value={f.holdUntil} onChange={set('holdUntil')} /></div>
        </div>
        <PriceFields id="edit" price={price} onChange={(p) => { setPrice(p); setErr('') }} guests={f.guests} oldAmount={oldAmount} />
        <PaymentRows rows={rows} setRows={(r) => { setRows(r); setErr('') }} by={session.name} amount={money.total} />
        <NotesField id="en" label="Customer Notes" hint="The customer will see this on WhatsApp." placeholder="Ye wala text customer ke pass whatsapp mei jayega." value={f.notes} onChange={(v) => { setF({ ...f, notes: v }); setErr('') }} />
        <NotesField id="epn" label="Internal/Private notes" hint="Only staff can see this. It is not sent to the customer." placeholder="Is field mei jo content likhenge wo private rahega." value={f.privateNotes} onChange={(v) => { setF({ ...f, privateNotes: v }); setErr('') }} />
        <div className="field"><label htmlFor="er">Reason for this edit (everyone can see it)</label><textarea id="er" className="input" value={f.reason} onChange={set('reason')} placeholder="Customer moved the event to the next day" /></div>
        {err && <p className="error-text" role="alert">{err}</p>}
      </form>
    </Modal>
  )
}

// ---------- All bookings of one slot ----------

/** Lists every booking of a hall slot. Another tentative booking can be added while none is confirmed. */
function SlotDialog({ hall, date, slot, guests, onClose, onView, onNew }: {
  hall: Hall; date: string; slot: Slot; guests?: number; onClose: () => void
  onView: (b: Booking) => void; onNew: (hall: Hall, date: string, slot: Slot, guests?: number) => void
}) {
  const { findAll } = useData()
  const list = findAll(hall.id, date, slot)
  const confirmed = list.some((b) => b.status === 'confirmed')
  const canAdd = !confirmed && date >= today() && hall.statusId === '1'
  return (
    <Modal
      title={`${hall.name} · ${slot.label}`}
      subtitle={`${fmtLong(date)} · ${fmtTime(slot.start)} – ${fmtTime(slot.end)}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Close</button>
          {canAdd && <button className="btn primary" onClick={() => onNew(hall, date, slot, guests)}>Add another tentative booking</button>}
        </>
      }
    >
      <p className="muted">
        {confirmed
          ? 'This slot is confirmed. Release the other holds below, if any.'
          : `${list.length} tentative ${list.length === 1 ? 'booking' : 'bookings'}. The first customer to pay the advance gets the slot.`}
      </p>
      {list.map((b) => (
        <button key={b.ref} className="slot-item" onClick={() => onView(b)}>
          <span className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
            <b>{b.customer}</b>
            <StatusPill state={b.status} />
          </span>
          <span className="muted">{b.event} · {b.guests} guests · Total: {totalText(b)}{b.dj ? ' · DJ' : ''}{b.deco ? ' · Decoration' : ''}</span>
          <span className="muted">Created by {b.createdBy}{b.createdAt ? ` · ${fmtStamp(b.createdAt)}` : ''}</span>
        </button>
      ))}
    </Modal>
  )
}
