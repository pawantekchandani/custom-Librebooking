import { useState } from 'react'
import { DEFAULT_DECO, NO_DJ, reportPdf, type Booking } from '../api'
import { fmtMoney, fmtShort, fmtTime, today } from '../dates'
import { Modal, useToast } from './ui'

/** Admin only: downloads the bookings shown in the report as CSV, Excel or PDF, with the chosen columns. */

type Format = 'csv' | 'xlsx' | 'pdf'
const FORMATS: { id: Format; label: string }[] = [{ id: 'xlsx', label: 'Excel' }, { id: 'csv', label: 'CSV' }, { id: 'pdf', label: 'PDF' }]

interface Column {
  id: string
  label: string
  type: 'text' | 'number' | 'date' // a date is "YYYY-MM-DD"
  get: (b: Booking, slotLabel: (start: string) => string) => string | number
  on: boolean // ticked when the window opens
  width: number
  long?: boolean // in the PDF, long text goes on its own line below the booking
}

const fmtDay = (d: string) => (d ? fmtShort(d) : '')
const fmtDayTime = (stamp: string) => { const [d, t] = stamp.split(' '); return [fmtDay(d), t && fmtTime(t)].filter(Boolean).join(', ') }

// The ticked ones are the columns of the report on screen.
const COLUMNS: Column[] = [
  { id: 'date', label: 'Date', type: 'date', get: (b) => b.date, on: true, width: 13 },
  { id: 'slot', label: 'Slot', type: 'text', get: (b, s) => s(b.start), on: true, width: 10 },
  { id: 'time', label: 'Time', type: 'text', get: (b) => `${fmtTime(b.start)} – ${fmtTime(b.end)}`, on: false, width: 16 },
  { id: 'hall', label: 'Hall', type: 'text', get: (b) => b.hallName, on: true, width: 16 },
  { id: 'customer', label: 'Customer', type: 'text', get: (b) => b.customer, on: true, width: 24 },
  { id: 'phone', label: 'Mobile', type: 'text', get: (b) => [b.phone, ...b.otherPhones].filter(Boolean).join(', '), on: false, width: 24 },
  { id: 'event', label: 'Event type', type: 'text', get: (b) => b.event, on: true, width: 16 },
  { id: 'guests', label: 'Guests', type: 'number', get: (b) => b.guests, on: true, width: 9 },
  { id: 'status', label: 'Status', type: 'text', get: (b) => (b.status === 'confirmed' ? 'Confirmed' : 'Tentative'), on: true, width: 11 },
  { id: 'pricing', label: 'Pricing mode', type: 'text', get: (b) => b.pricing, on: false, width: 13 },
  { id: 'plate', label: 'Per plate cost', type: 'number', get: (b) => b.plate || '', on: false, width: 14 },
  { id: 'amount', label: 'Booking amount', type: 'number', get: (b) => (b.undecided ? 'Not Decided' : b.amount), on: false, width: 16 },
  { id: 'dj', label: 'DJ amount', type: 'number', get: (b) => (b.dj === 'Separate' ? b.djAmount : b.dj || NO_DJ), on: false, width: 12 },
  { id: 'deco', label: 'Decoration amount', type: 'number', get: (b) => (b.deco === 'Separate' ? b.decoAmount : b.deco || DEFAULT_DECO), on: false, width: 18 },
  { id: 'total', label: 'Total amount', type: 'number', get: (b) => (b.undecided ? 'Not Decided' : b.total), on: true, width: 14 },
  { id: 'advance', label: 'Advance', type: 'number', get: (b) => b.advance, on: true, width: 12 },
  { id: 'pending', label: 'Pending', type: 'number', get: (b) => (b.undecided && b.status === 'confirmed' ? 'Not Decided' : b.pending), on: true, width: 12 },
  { id: 'payments', label: 'Payment details', type: 'text', get: (b) => b.payments.map((p) => [fmtDay(p.date), fmtMoney(p.amount), p.mode, p.by && `received by ${p.by}`].filter(Boolean).join(', ')).join('; '), on: false, width: 45, long: true },
  { id: 'holdUntil', label: 'Hold until', type: 'text', get: (b) => (b.holdUntil ? fmtDayTime(b.holdUntil.replace('T', ' ')) : ''), on: false, width: 20 },
  { id: 'createdBy', label: 'Created by', type: 'text', get: (b) => b.createdBy, on: true, width: 20 },
  { id: 'createdAt', label: 'Created on', type: 'text', get: (b) => fmtDayTime(b.createdAt), on: false, width: 22 },
  { id: 'lastEdit', label: 'Last edit', type: 'text', get: (b) => { const e = b.edits[b.edits.length - 1]; return e ? `${e.by}, ${fmtDayTime(e.at)}: ${e.reason}` : '' }, on: true, width: 40, long: true },
  { id: 'notes', label: 'Customer Notes', type: 'text', get: (b) => b.notes, on: false, width: 40, long: true },
  { id: 'privateNotes', label: 'Internal/Private notes', type: 'text', get: (b) => b.privateNotes, on: false, width: 40, long: true },
]

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** One CSV cell. Text that starts like a formula gets a ' in front, so Excel does not run it. */
function csvCell(v: string | number): string {
  const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function ReportExport({ rows, period, slotLabel, onClose }: {
  rows: Booking[]
  period: string // what the report covers, shown in the PDF heading
  slotLabel: (start: string) => string
  onClose: () => void
}) {
  const toast = useToast()
  const [format, setFormat] = useState<Format>('xlsx')
  const [picked, setPicked] = useState<Set<string>>(() => new Set(COLUMNS.filter((c) => c.on).map((c) => c.id)))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const cols = COLUMNS.filter((c) => picked.has(c.id))
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n })

  const download = async () => {
    setBusy(true)
    setErr('')
    const name = `baithak-report-${today()}.${format}`
    try {
      if (format === 'csv') {
        const lines = [cols.map((c) => csvCell(c.label)), ...rows.map((b) => cols.map((c) => { const v = c.get(b, slotLabel); return csvCell(c.type === 'date' ? fmtDay(String(v)) : v) }))]
        // The mark at the start tells Excel that the file is UTF-8, so Hindi text and ₹ show correctly.
        save(new Blob(['\uFEFF' + lines.map((l) => l.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), name)
      } else if (format === 'xlsx') {
        const { default: writeExcelFile } = await import('write-excel-file/browser')
        const head = cols.map((c) => ({ value: c.label, fontWeight: 'bold' as const }))
        const body = rows.map((b) => cols.map((c) => {
          const v = c.get(b, slotLabel)
          if (v === '') return null
          if (c.type === 'date') return { value: new Date(`${v}T00:00:00Z`), type: Date, format: 'dd mmm yy' }
          return typeof v === 'number' ? { value: v, type: Number, format: '#,##0' } : { value: v, type: String }
        }))
        save(await writeExcelFile([head, ...body], { sheet: 'Bookings', columns: cols.map((c) => ({ width: c.width })), stickyRowsCount: 1 }).toBlob(), name)
      } else {
        save(await reportPdf({
          subtitle: `${period} · ${rows.length} ${rows.length === 1 ? 'booking' : 'bookings'}`,
          columns: cols.map((c) => ({ label: c.label, number: c.type === 'number', long: !!c.long })),
          rows: rows.map((b) => cols.map((c) => {
            const v = c.get(b, slotLabel)
            const text = c.type === 'date' ? fmtDay(String(v)) : typeof v === 'number' ? v.toLocaleString('en-IN') : v
            return text.replace(/\b(\d\d) ([A-Z][a-z]{2}) (\d\d)\b/g, '$1\u00a0$2\u00a0$3') // a date stays on one line
          })),
        }), name)
      }
      toast('Report downloaded.')
      onClose()
    } catch (e) {
      setErr((e as Error).message || 'The report could not be downloaded.')
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Download report"
      subtitle={`${rows.length} ${rows.length === 1 ? 'booking' : 'bookings'}, with the filters you have chosen`}
      onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Close</button>
        <button className="btn primary" onClick={download} disabled={busy || cols.length === 0}>{busy ? 'Preparing…' : `Download ${FORMATS.find((x) => x.id === format)!.label}`}</button>
      </>}
    >
      <div className="field" role="group" aria-label="File type">
        <label>File type</label>
        <div className="report-presets">
          {FORMATS.map((x) => <button key={x.id} className={`btn small${format === x.id ? ' on' : ''}`} aria-pressed={format === x.id} onClick={() => setFormat(x.id)}>{x.label}</button>)}
        </div>
      </div>
      <div className="field" role="group" aria-label="Columns">
        <label>Columns to keep ({cols.length} of {COLUMNS.length})</label>
        <div className="report-presets">
          <button className="btn small" onClick={() => setPicked(new Set(COLUMNS.map((c) => c.id)))}>Select all</button>
          <button className="btn small" onClick={() => setPicked(new Set())}>Clear all</button>
        </div>
        <div className="export-cols">
          {COLUMNS.map((c) => (
            <label key={c.id}><input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} /> {c.label}</label>
          ))}
        </div>
      </div>
      {err && <p className="error-text" role="alert">{err}</p>}
    </Modal>
  )
}
