import { createContext, useCallback, useContext, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import type { Booking, Status } from '../api'
import { addDays, fmtLong, fmtShort, today } from '../dates'

export type CellState = Status | 'free' | 'closed'

const LABEL: Record<CellState, string> = {
  free: 'Free',
  tentative: 'Tentative',
  confirmed: 'Confirmed',
  closed: 'Closed',
}

/** Name for a slot that holds more than one booking: 2 = Double booked, 3 = Triple booked. */
export function multiLabel(count: number) {
  return count === 2 ? 'Double booked' : count === 3 ? 'Triple booked' : `${count}× booked`
}

/** A big red warning box. */
export function BigAlert({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="big-alert" role="alert">
      <b>⚠ {title}</b>
      {children}
    </div>
  )
}

export function StatusPill({ state, children }: { state: CellState; children?: ReactNode }) {
  return (
    <span className={`pill ${state}`}>
      <span className="dot" />
      {children ?? LABEL[state]}
    </span>
  )
}

export function Legend() {
  return (
    <div className="legend">
      <StatusPill state="free" />
      <StatusPill state="tentative" />
      <StatusPill state="confirmed" />
    </div>
  )
}

export function Modal({ title, subtitle, onClose, children, footer }: {
  title: ReactNode
  subtitle?: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="btn ghost icon-btn" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

/** A date box that always shows DD MMM YY. A plain date input shows the format of the device. */
export function DateInput({ value, className = '', style, ...rest }: Omit<ComponentProps<'input'>, 'type' | 'value'> & { value: string }) {
  const openPicker = (el: HTMLInputElement) => {
    try { el.showPicker() } catch { /* an old browser opens it by itself */ }
  }
  return (
    <div className={`date-input ${className}`}>
      <input
        {...rest} className="input" style={style} type="date" value={value}
        onClick={(e) => openPicker(e.currentTarget)}
        onKeyDown={(e) => {
          // The browser's own text is hidden, so a date is picked and not typed.
          if (e.key === 'Tab' || e.key === 'Escape' || e.metaKey || e.ctrlKey) return
          e.preventDefault()
          if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') openPicker(e.currentTarget)
        }}
      />
      <span className={`input date-text${value ? '' : ' muted'}`} style={style} aria-hidden="true">{value ? fmtShort(value) : 'DD MMM YY'}</span>
    </div>
  )
}

export function DatePager({ date, onChange, step = 1, label }: {
  date: string
  onChange: (d: string) => void
  step?: number
  label?: string
}) {
  return (
    <div className="toolbar">
      <button className="btn icon-btn" onClick={() => onChange(addDays(date, -step))} aria-label="Previous">‹</button>
      <button className="btn" onClick={() => onChange(today())}>Today</button>
      <button className="btn icon-btn" onClick={() => onChange(addDays(date, step))} aria-label="Next">›</button>
      <DateInput className="pager-date" aria-label="Date" value={date} onChange={(e) => e.target.value && onChange(e.target.value)} />
      {label !== '' && <h2 style={{ marginLeft: 8 }}>{label ?? fmtLong(date)}</h2>}
    </div>
  )
}

export function holdState(b: Booking): 'expired' | 'today' | 'ok' | 'none' {
  if (b.status !== 'tentative' || !b.holdUntil) return 'none'
  const t = today()
  if (b.holdUntil < t) return 'expired'
  if (b.holdUntil === t) return 'today'
  return 'ok'
}

// ---------- Toast ----------

const ToastContext = createContext<(msg: string) => void>(() => {})

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState('')
  const show = useCallback((m: string) => {
    setMsg(m)
    window.setTimeout(() => setMsg(''), 3200)
  }, [])
  return (
    <ToastContext.Provider value={show}>
      {children}
      {msg && <div className="toast" role="status">{msg}</div>}
    </ToastContext.Provider>
  )
}

export const useToast = () => useContext(ToastContext)
