import { useEffect, useState, type FormEvent } from 'react'
import { getStaff, getStaffNumbers, saveStaffNumbers, getSlackMembers, type StaffNumber, saveHall, setRole, type Hall, type Role, type StaffUser } from '../api'
import { useSession } from '../auth'
import { HOLD_DAYS } from '../components/BookingDialogs'
import { Modal, StatusPill, useToast } from '../components/ui'
import { useData } from '../data'
import { fmtTime } from '../dates'

// Admin screens of LibreBooking itself, for the few things its API cannot do.
// LibreBooking's own admin screens. In the local Docker setup they are on port 8080; online they share this site.
const LB_ADMIN = ['8090', '5173'].includes(window.location.port) ? `${window.location.protocol}//${window.location.hostname}:8080/Web/admin` : '/Web/admin'

// ---------- Halls ----------

export function SettingsHalls() {
  const { halls, slots } = useData()
  const [edit, setEdit] = useState<Hall | 'new' | null>(null)
  const visible = halls.filter((h) => h.statusId !== '0')

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Halls</h1>
          <p>Capacity and open or closed status for each hall.</p>
        </div>
        <button className="btn gold" onClick={() => setEdit('new')}>Add hall</button>
      </div>
      <div className="grid-2">
        {visible.map((h) => (
          <div key={h.id} className="card">
            <div className="row">
              <span className="big-name">{h.name}</span>
              {h.statusId === '1' ? <StatusPill state="free">Open</StatusPill> : <StatusPill state="closed">Closed</StatusPill>}
            </div>
            <div style={{ fontSize: 40, fontWeight: 600, marginTop: 8 }}>{h.capacity}<span className="muted" style={{ fontSize: 18, fontWeight: 400 }}> guests</span></div>
            <div className="row" style={{ marginTop: 8 }}>
              <span className="muted">Needs approval · {slots.map((s) => s.label).join(', ')}</span>
              <button className="btn small" onClick={() => setEdit(h)}>Edit</button>
            </div>
          </div>
        ))}
      </div>
      {edit && <HallDialog hall={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </>
  )
}

function HallDialog({ hall, onClose }: { hall: Hall | null; onClose: () => void }) {
  const { refresh } = useData()
  const toast = useToast()
  const [name, setName] = useState(hall?.name ?? '')
  const [cap, setCap] = useState(String(hall?.capacity ?? ''))
  const [open, setOpen] = useState(hall ? hall.statusId === '1' : true)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setErr('Enter a hall name.')
    if (!Number(cap)) return setErr('Enter the guest capacity.')
    setBusy(true)
    try {
      await saveHall({ id: hall?.id, name: name.trim(), capacity: Number(cap), statusId: open ? '1' : '2' })
      await refresh()
      toast(hall ? 'Hall saved.' : 'Hall added.')
      onClose()
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={hall ? `Edit ${hall.name}` : 'Add hall'}
      onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" form="hall-form" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></>}
    >
      <form id="hall-form" onSubmit={submit} style={{ display: 'contents' }}>
        <div className="field"><label htmlFor="hn">Hall name</label><input id="hn" className="input" value={name} onChange={(e) => { setName(e.target.value); setErr('') }} placeholder="Baithak" /></div>
        <div className="field"><label htmlFor="hc">Guest capacity</label><input id="hc" className="input" inputMode="numeric" value={cap} onChange={(e) => { setCap(e.target.value.replace(/\D/g, '')); setErr('') }} placeholder="300" /></div>
        <div className="field">
          <label>Status</label>
          <div className="seg">
            <button type="button" className={open ? 'on' : ''} onClick={() => setOpen(true)}>Open for bookings</button>
            <button type="button" className={!open ? 'on' : ''} onClick={() => setOpen(false)}>Closed (repair, private use)</button>
          </div>
        </div>
        {err && <p className="error-text" role="alert">{err}</p>}
      </form>
    </Modal>
  )
}

// ---------- Slots ----------

export function SettingsSlots() {
  const { slots } = useData()
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Slots and holds</h1>
          <p>The time slots every hall is booked in, and how long a tentative booking is held.</p>
        </div>
        <a className="btn" href={`${LB_ADMIN}/manage_schedules.php`} target="_blank" rel="noreferrer">Change slots ↗</a>
      </div>
      <div className="grid-2">
        {slots.map((s) => (
          <div key={s.start} className="card">
            <div className="big-name">{s.label}</div>
            <div style={{ fontSize: 34, fontWeight: 600, marginTop: 6 }}>{fmtTime(s.start)} – {fmtTime(s.end)}</div>
            <div className="muted">Every day, all halls</div>
          </div>
        ))}
        <div className="card">
          <div className="big-name">Tentative hold</div>
          <div style={{ fontSize: 34, fontWeight: 600, marginTop: 6 }}>{HOLD_DAYS} days</div>
          <div className="muted">Default "hold until" date on a new booking. Staff can shorten it.</div>
        </div>
        <div className="card">
          <div className="big-name">Approval</div>
          <div style={{ fontSize: 22, fontWeight: 500, marginTop: 10 }}>Front desk bookings start as tentative. Managers confirm them.</div>
        </div>
      </div>
      <p className="muted" style={{ marginTop: 18 }}>Slot times live in LibreBooking's schedule layout. Its API cannot change them, so "Change slots" opens LibreBooking's own screen.</p>
    </>
  )
}

// ---------- Staff ----------

const ROLE_TEXT: Record<Role, string> = {
  staff: 'Can book. Bookings start as tentative.',
  manager: 'Records payments. Sees the booking report without money totals. Cannot cancel or release bookings.',
  supervisor: 'Edits bookings (each edit needs a reason) and records payments. Cannot cancel, see the dashboard or money totals, or change settings.',
  admin: 'Everything, plus halls, slots and staff.',
}

/** The people who get every booking on WhatsApp and Slack, in any role, with or without a login. */
function WhatsAppNumbers({ names }: { names: string[] }) {
  const toast = useToast()
  const [rows, setRows] = useState<StaffNumber[] | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [members, setMembers] = useState<{ id: string; name: string }[]>([])
  useEffect(() => { getSlackMembers().then(setMembers).catch(() => setErr('Could not load the Slack list.')) }, [])
  useEffect(() => { getStaffNumbers().then(setRows).catch((e) => setErr((e as Error).message)) }, [])

  const edit = (i: number, k: keyof StaffNumber, v: string) => { setRows(rows!.map((r, j) => (j === i ? { ...r, [k]: v } : r))); setErr('') }

  async function save() {
    setBusy(true)
    setErr('')
    try {
      setRows(await saveStaffNumbers(rows!))
      toast('Staff notifications saved.')
    } catch (e) {
      setErr((e as Error).message)
    }
    setBusy(false)
  }

  return (
    <section style={{ marginTop: 28 }}>
      <h2>Staff notifications</h2>
      <p className="muted">These people get every new and changed booking on WhatsApp and as a Slack message. Add each new staff member here.</p>
      <div className="card">
        {rows === null && !err && <p className="muted">Loading numbers…</p>}
        {rows?.map((r, i) => (
          <div className="pay-row" key={i} style={{ marginBottom: 8 }}>
            <input className="input" value={r.name} list="staff-names" onChange={(e) => edit(i, 'name', e.target.value)} placeholder="Name" aria-label={`Name ${i + 1}`} />
            <input className="input" value={r.phone} inputMode="tel" onChange={(e) => edit(i, 'phone', e.target.value)} placeholder="Mobile number" aria-label={`Mobile number ${i + 1}`} />
            <select className="input" value={r.slack ?? ''} onChange={(e) => edit(i, 'slack', e.target.value)} aria-label={`Slack account ${i + 1}`}>
              <option value="">No Slack</option>
              {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              {r.slack && !members.some((m) => m.id === r.slack) && <option value={r.slack}>{r.slack}</option>}
            </select>
            <button type="button" className="btn ghost icon-btn" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.name || 'number'}`}>×</button>
          </div>
        ))}
        <datalist id="staff-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
        {err && <p className="error-text" role="alert">{err}</p>}
        {rows && (
          <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
            <button type="button" className="btn small" onClick={() => setRows([...rows, { name: '', phone: '', slack: '' }])}>+ Add person</button>
            <button type="button" className="btn small primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        )}
      </div>
    </section>
  )
}

export function SettingsStaff() {
  const session = useSession()
  const toast = useToast()
  const [users, setUsers] = useState<StaffUser[] | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState('')

  const load = () => getStaff().then(setUsers).catch((e) => setErr((e as Error).message))
  useEffect(() => { load() }, [])

  async function change(u: StaffUser, role: Role) {
    setBusy(u.id)
    try {
      await setRole(u.id, role)
      await load()
      toast(`${u.name} is now ${role === 'admin' ? 'an admin' : `a ${role}`}.`)
    } catch (e) {
      toast((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Staff and roles</h1>
          <p>Who can book, who can confirm, and who can change settings.</p>
        </div>
        <a className="btn gold" href={`${LB_ADMIN}/manage_users.php`} target="_blank" rel="noreferrer">Add staff ↗</a>
      </div>
      <div className="grid-4" style={{ marginBottom: 20 }}>
        {(['staff', 'manager', 'supervisor', 'admin'] as Role[]).map((r) => (
          <div key={r} className="stat"><div className="label" style={{ textTransform: 'capitalize' }}>{r}</div><div style={{ fontSize: 17, marginTop: 6 }}>{ROLE_TEXT[r]}</div></div>
        ))}
      </div>
      {err && <p className="error-text">{err}</p>}
      <div className="card" style={{ padding: 0 }}>
        {(users ?? []).map((u, i) => (
          <div key={u.id} className="row" style={{ padding: '16px 22px', borderTop: i ? '1px solid var(--border)' : 'none' }}>
            <div>
              <div className="big-name" style={{ fontSize: 19 }}>{u.name}</div>
              <div className="muted">{u.userName} · {u.email}</div>
            </div>
            <div className="seg">
              {(['staff', 'manager', 'supervisor', 'admin'] as Role[]).map((r) => (
                <button key={r} className={u.role === r ? 'on' : ''} disabled={!!busy || u.id === session.userId} onClick={() => u.role !== r && change(u, r)} style={{ textTransform: 'capitalize' }}>{r}</button>
              ))}
            </div>
          </div>
        ))}
        {users === null && !err && <div className="empty">Loading staff…</div>}
      </div>
      <p className="muted" style={{ marginTop: 14 }}>You can't change your own role. LibreBooking's API cannot create logins, so "Add staff" opens LibreBooking's own user screen.</p>
      <WhatsAppNumbers names={(users ?? []).map((u) => u.name)} />
    </>
  )
}
