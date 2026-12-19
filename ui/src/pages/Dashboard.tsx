import { BarElement, CategoryScale, Chart as ChartJS, LinearScale, Tooltip, type ChartOptions } from 'chart.js'
import { useState } from 'react'
import { Bar } from 'react-chartjs-2'
import { useData } from '../data'
import { addDays, fmtMoney, fmtShort, fmtWeekday, today, weekStart } from '../dates'

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip)
ChartJS.defaults.font.family = "'Fira Sans', system-ui, sans-serif"

const CONF = '#2f6fbf'
const TENT = '#e3a21a'
const MAROON = '#742525'

const base = (horizontal = false, stacked = true): ChartOptions<'bar'> => ({
  responsive: true,
  maintainAspectRatio: false,
  indexAxis: horizontal ? 'y' : 'x',
  plugins: { legend: { display: false }, tooltip: { bodyFont: { size: 15 }, titleFont: { size: 15 } } },
  scales: {
    x: { stacked, grid: { display: horizontal, color: '#eee6dc' }, border: { display: false }, ticks: { font: { size: 15 }, color: '#6b605a' } },
    y: { stacked, grid: { display: !horizontal, color: '#eee6dc' }, border: { display: false }, ticks: { font: { size: 15 }, color: '#6b605a', precision: 0 } },
  },
})

const bar = (label: string, data: number[], color: string) => ({
  label, data, backgroundColor: color, borderRadius: 6, maxBarThickness: 34, borderSkipped: false as const,
})

export function Dashboard() {
  const { bookings, activeHalls, slots } = useData()
  const [days, setDays] = useState(45)
  const from = today()
  const to = addDays(from, days - 1)
  const inRange = bookings.filter((b) => b.date >= from && b.date <= to)
  const conf = inRange.filter((b) => b.status === 'confirmed')
  const tent = inRange.filter((b) => b.status === 'tentative')
  const capacity = days * activeHalls.filter((h) => h.statusId === '1').length * slots.length
  const filled = capacity ? Math.round((inRange.length / capacity) * 100) : 0
  const advance = inRange.reduce((a, b) => a + b.advance, 0)
  const guests = conf.reduce((a, b) => a + b.guests, 0)

  const weeks: string[] = []
  for (let w = weekStart(from); w <= to; w = addDays(w, 7)) weeks.push(w)
  const inWeek = (list: typeof inRange, w: string) => list.filter((b) => b.date >= w && b.date < addDays(w, 7)).length

  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  const byDow = dow.map((d) => inRange.filter((b) => fmtWeekday(b.date) === d).length)

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p>Bookings from today to {fmtShort(to)}.</p>
        </div>
        <div className="seg">
          {[30, 45, 90].map((n) => <button key={n} className={days === n ? 'on' : ''} onClick={() => setDays(n)}>Next {n} days</button>)}
        </div>
      </div>

      <div className="grid-4" style={{ marginBottom: 22 }}>
        <div className="stat"><div className="label">Bookings</div><div className="value">{inRange.length}</div><div className="hint">{filled}% of slots filled</div></div>
        <div className="stat"><div className="label">Confirmed</div><div className="value" style={{ color: 'var(--conf-fg)' }}>{conf.length}</div><div className="hint">{guests.toLocaleString('en-IN')} guests expected</div></div>
        <div className="stat"><div className="label">Tentative</div><div className="value" style={{ color: 'var(--tent-fg)' }}>{tent.length}</div><div className="hint">to follow up</div></div>
        <div className="stat"><div className="label">Advance received</div><div className="value" style={{ fontSize: 34 }}>{fmtMoney(advance)}</div><div className="hint">across all bookings</div></div>
      </div>

      <div className="card" style={{ marginBottom: 18 }}>
        <div className="row" style={{ marginBottom: 10 }}>
          <h2>Bookings by week</h2>
          <div className="legend"><span className="pill confirmed"><span className="dot" />Confirmed</span><span className="pill tentative"><span className="dot" />Tentative</span></div>
        </div>
        <div style={{ position: 'relative', height: 300 }}>
          <Bar
            aria-label="Bookings per week, confirmed and tentative"
            role="img"
            options={base()}
            data={{ labels: weeks.map((w) => fmtShort(w < from ? from : w)), datasets: [bar('Confirmed', weeks.map((w) => inWeek(conf, w)), CONF), bar('Tentative', weeks.map((w) => inWeek(tent, w)), TENT)] }}
          />
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>By hall</h2>
          <div style={{ position: 'relative', height: 260 }}>
            <Bar
              aria-label="Bookings per hall"
              role="img"
              options={base(true)}
              data={{
                labels: activeHalls.map((h) => h.name),
                datasets: [
                  bar('Confirmed', activeHalls.map((h) => conf.filter((b) => b.hallId === h.id).length), CONF),
                  bar('Tentative', activeHalls.map((h) => tent.filter((b) => b.hallId === h.id).length), TENT),
                ],
              }}
            />
          </div>
        </div>
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>Busiest days</h2>
          <div style={{ position: 'relative', height: 260 }}>
            <Bar aria-label="Bookings by weekday" role="img" options={base(false, false)} data={{ labels: dow, datasets: [bar('Bookings', byDow, MAROON)] }} />
          </div>
        </div>
      </div>
    </>
  )
}
