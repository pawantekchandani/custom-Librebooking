import { useState } from 'react'
import { DatePager, Legend } from '../components/ui'
import { useData } from '../data'
import { today } from '../dates'
import { SlotTile, useCell } from './shared'

export function DayBoard() {
  const { activeHalls, slots } = useData()
  const [date, setDate] = useState(today())
  const cellOf = useCell()
  const counts = { free: 0, tentative: 0, confirmed: 0 }
  for (const h of activeHalls) for (const s of slots) {
    const st = cellOf(h, date, s).state
    if (st in counts) counts[st as keyof typeof counts]++
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Day board</h1>
          <p>All halls for one day. Tap a free slot to book it.</p>
        </div>
        <Legend />
      </div>
      <div className="row" style={{ marginBottom: 20, flexWrap: 'wrap' }}>
        <DatePager date={date} onChange={setDate} />
        <div className="toolbar" style={{ fontSize: 18 }}>
          <span><b style={{ fontSize: 26, color: 'var(--free-fg)' }}>{counts.free}</b> free</span>
          <span><b style={{ fontSize: 26, color: 'var(--tent-fg)' }}>{counts.tentative}</b> tentative</span>
          <span><b style={{ fontSize: 26, color: 'var(--conf-fg)' }}>{counts.confirmed}</b> confirmed</span>
        </div>
      </div>
      <div className="grid-2">
        {activeHalls.map((h) => (
          <div key={h.id} className="card">
            <div className="row" style={{ marginBottom: 14 }}>
              <span className="big-name">{h.name}</span>
              <span className="muted">{h.capacity} guests</span>
            </div>
            <div className="list" style={{ gap: 10 }}>
              {slots.map((s) => <SlotTile key={s.start} hall={h} date={date} slot={s} />)}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
