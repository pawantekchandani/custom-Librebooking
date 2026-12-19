import type React from 'react'
import { Fragment, useState } from 'react'
import { DatePager, Legend, multiLabel } from '../components/ui'
import { useData } from '../data'
import { addDays, fmtShort, fmtWeekday, today } from '../dates'
import { useCell, useOpenCell } from './shared'

export function WeekGrid() {
  const { activeHalls, slots } = useData()
  const [start, setStart] = useState(today())
  const cellOf = useCell()
  const open = useOpenCell()
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i))
  const free = days.reduce((acc, d) => acc + activeHalls.reduce((a, h) => a + slots.filter((s) => cellOf(h, d, s).state === 'free').length, 0), 0)

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Week grid</h1>
          <p>Seven days, every hall. Tap any cell to book or open it.</p>
        </div>
        <Legend />
      </div>
      <div className="row" style={{ marginBottom: 20, flexWrap: 'wrap' }}>
        <DatePager date={start} onChange={setStart} step={7} label={`${fmtShort(start)} – ${fmtShort(addDays(start, 6))}`} />
        <div style={{ fontSize: 18 }} className="muted">Free slots in these 7 days: <b style={{ fontSize: 28, color: 'var(--text)' }}>{free}</b></div>
      </div>
      <div className="card" style={{ padding: 16, overflowX: 'auto' }}>
        <div className="week" style={{ '--halls': activeHalls.length } as React.CSSProperties}>
          <div /><div />
          {activeHalls.map((h) => <div key={h.id} className="h">{h.name}<div className="muted" style={{ fontWeight: 400, fontSize: 14 }}>{h.capacity} guests</div></div>)}
          {days.map((d, di) => (
            <Fragment key={d}>
              {di > 0 && <div className="row-sep" />}
              {slots.map((s, si) => (
                <Fragment key={s.start}>
                  {si === 0 ? (
                    <div className={`day ${d === today() ? 'today' : ''}`} style={{ gridRow: `span ${slots.length}` }}>
                      <strong>{fmtWeekday(d)}</strong>
                      <span>{fmtShort(d)}</span>
                    </div>
                  ) : null}
                  <div className="muted" style={{ alignSelf: 'center', fontSize: 15 }}>{s.label}</div>
                  {activeHalls.map((h) => {
                    const c = cellOf(h, d, s)
                    return (
                      <button key={h.id} className={`cell ${c.state}`} onClick={() => open(c, h, d, s)} disabled={c.state === 'closed'} title={c.booking ? `${c.booking.title} · ${c.booking.guests} guests` : undefined}>
                        {c.booking ? (<><b>{c.state === 'tentative' ? 'Tentative' : 'Confirmed'}</b>{c.count > 1 && <span className="multi-badge">⚠ {multiLabel(c.count)}</span>}{c.booking.event || c.booking.title}</>) : c.state === 'free' ? 'Free' : '—'}
                      </button>
                    )
                  })}
                </Fragment>
              ))}
            </Fragment>
          ))}
        </div>
      </div>
    </>
  )
}
