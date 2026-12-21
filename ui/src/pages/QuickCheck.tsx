import { useState } from 'react'
import { Legend, StatusPill } from '../components/ui'
import { useData } from '../data'
import { addDays, fmtLong, fmtWeekday, fmtShort, fmtTime, today } from '../dates'
import { multiLabel } from '../components/ui'
import { SlotTile, useCell, useOpenCell } from './shared'

export function QuickCheck() {
  const { activeHalls, slots, loading } = useData()
  const [date, setDate] = useState(today())
  const cellOf = useCell()
  const openCell = useOpenCell()

  const fits = activeHalls
  const freeCount = fits.reduce((acc, h) => acc + slots.filter((s) => cellOf(h, date, s).state === 'free').length, 0)

  // Next 7 days: the booked slots of each day, and how many slots are still free.
  const nextDays = Array.from({ length: 7 }, (_, i) => addDays(date, i + 1)).map((d) => ({
    d,
    free: fits.reduce((acc, h) => acc + slots.filter((s) => cellOf(h, d, s).state === 'free').length, 0),
    booked: fits.flatMap((h) => slots.map((s) => ({ h, s, cell: cellOf(h, d, s) })).filter((x) => x.cell.booking)),
  }))

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Check a date</h1>
          <p>Pick a date to see which halls are free.</p>
        </div>
        <Legend />
      </div>

      <div className="card qc-search">
        <div className="field qc-date">
          <label htmlFor="qd">Event date</label>
          <input id="qd" className="input" type="date" value={date} min={today()} onChange={(e) => e.target.value && setDate(e.target.value)} style={{ height: 56, fontSize: 20 }} />
        </div>
        <div className="qc-count">
          <div className="muted">{fmtLong(date)}</div>
          <div style={{ fontSize: 34, fontWeight: 600, lineHeight: 1.2 }}>
            {loading ? '…' : freeCount} <span style={{ fontSize: 19, fontWeight: 400 }} className="muted">free {freeCount === 1 ? 'slot' : 'slots'}</span>
          </div>
        </div>
      </div>

      <div className="list">
        {fits.map((h) => (
          <div key={h.id} className="card hall-row">
            <div>
              <div className="big-name">{h.name}</div>
              <div className="muted">Up to {h.capacity} guests</div>
              {h.statusId !== '1' && <div style={{ marginTop: 6 }}><StatusPill state="closed">Closed now</StatusPill></div>}
            </div>
            {slots.map((s) => <SlotTile key={s.start} hall={h} date={date} slot={s} />)}
          </div>
        ))}
      </div>

      <h2 style={{ margin: '30px 0 12px' }}>Next 7 days</h2>
      <div className="list">
        {nextDays.map(({ d, free, booked }) => (
          <div key={d} className="card n7-day">
            <div className="n7-head">
              <div><b>{fmtWeekday(d)}, {fmtShort(d)}</b> <span className="muted">· {booked.length} booked · {free} free</span></div>
              <button className="btn small" onClick={() => { setDate(d); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>Open this date</button>
            </div>
            {booked.length === 0 && <p className="muted">No bookings.</p>}
            {booked.map(({ h, s, cell }) => (
              <button key={`${h.id}-${s.start}`} className={`n7-row ${cell.state}`} onClick={() => openCell(cell, h, d, s)}>
                <span className="n7-where">{h.name} · {s.label} <span className="muted">{fmtTime(s.start)} – {fmtTime(s.end)}</span></span>
                <span className="n7-what">{cell.booking!.event || cell.booking!.title} · {cell.booking!.customer} · {cell.booking!.guests} guests</span>
                <span className="n7-state">{cell.state === 'confirmed' ? 'Confirmed' : 'Tentative'}{cell.count > 1 && ` · ⚠ ${multiLabel(cell.count)}`}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}
