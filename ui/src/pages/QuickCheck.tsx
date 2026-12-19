import { useState } from 'react'
import { Legend, StatusPill } from '../components/ui'
import { useData } from '../data'
import { addDays, fmtLong, fmtWeekday, fmtShort, today } from '../dates'
import { SlotTile, useCell } from './shared'

export function QuickCheck() {
  const { activeHalls, slots, loading } = useData()
  const [date, setDate] = useState(today())
  const [guests, setGuests] = useState('')
  const cellOf = useCell()
  const n = Number(guests) || 0

  const fits = activeHalls.filter((h) => !n || h.capacity >= n)
  const tooSmall = activeHalls.filter((h) => n && h.capacity < n)
  const freeCount = fits.reduce((acc, h) => acc + slots.filter((s) => cellOf(h, date, s).state === 'free').length, 0)

  // Next 7 days: free slots for this guest count, to suggest other dates.
  const nextDays = Array.from({ length: 7 }, (_, i) => addDays(date, i + 1)).map((d) => ({
    d,
    free: fits.reduce((acc, h) => acc + slots.filter((s) => cellOf(h, d, s).state === 'free').length, 0),
  }))

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Check a date</h1>
          <p>Pick a date and guest count to see which halls are free.</p>
        </div>
        <Legend />
      </div>

      <div className="card" style={{ display: 'flex', gap: 18, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 22 }}>
        <div className="field" style={{ minWidth: 220 }}>
          <label htmlFor="qd">Event date</label>
          <input id="qd" className="input" type="date" value={date} min={today()} onChange={(e) => e.target.value && setDate(e.target.value)} style={{ height: 56, fontSize: 20 }} />
        </div>
        <div className="field" style={{ width: 200 }}>
          <label htmlFor="qg">Guests</label>
          <input id="qg" className="input" inputMode="numeric" value={guests} onChange={(e) => setGuests(e.target.value.replace(/\D/g, ''))} placeholder="Any" style={{ height: 56, fontSize: 20 }} />
        </div>
        <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
          <div className="muted">{fmtLong(date)}</div>
          <div style={{ fontSize: 34, fontWeight: 600, lineHeight: 1.2 }}>
            {loading ? '…' : freeCount} <span style={{ fontSize: 19, fontWeight: 400 }} className="muted">free {freeCount === 1 ? 'slot' : 'slots'}</span>
          </div>
        </div>
      </div>

      <div className="list">
        {fits.map((h) => (
          <div key={h.id} className="card" style={{ display: 'grid', gridTemplateColumns: '230px 1fr 1fr', gap: 16, alignItems: 'center' }}>
            <div>
              <div className="big-name">{h.name}</div>
              <div className="muted">Up to {h.capacity} guests</div>
              {h.statusId !== '1' && <div style={{ marginTop: 6 }}><StatusPill state="closed">Closed now</StatusPill></div>}
            </div>
            {slots.map((s) => <SlotTile key={s.start} hall={h} date={date} slot={s} guests={n || undefined} />)}
          </div>
        ))}
        {tooSmall.length > 0 && (
          <div className="card muted" style={{ fontSize: 18 }}>
            {tooSmall.map((h) => h.name).join(', ')}: too small for {n} guests.
          </div>
        )}
        {!loading && fits.length === 0 && (
          <div className="card empty"><h3>No hall fits {n} guests</h3><p>The largest hall takes {Math.max(0, ...activeHalls.map((h) => h.capacity))} guests.</p></div>
        )}
      </div>

      <h2 style={{ margin: '30px 0 12px' }}>Next 7 days</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 10 }}>
        {nextDays.map(({ d, free }) => (
          <button key={d} className={`tile ${free ? 'free' : 'closed'}`} style={{ alignItems: 'center', cursor: 'pointer' }} onClick={() => setDate(d)}>
            <span className="t-top">{fmtWeekday(d)}</span>
            <span className="t-main">{fmtShort(d)}</span>
            <span className="t-sub">{free} free</span>
          </button>
        ))}
      </div>
    </>
  )
}
