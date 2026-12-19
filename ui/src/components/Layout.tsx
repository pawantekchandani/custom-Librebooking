import { NavLink, Outlet } from 'react-router-dom'
import { canApprove, isAdmin, useAuth, useSession } from '../auth'
import { useData } from '../data'
import { today } from '../dates'

export function Layout() {
  const session = useSession()
  const { logout } = useAuth()
  const { bookings, error } = useData()
  const pending = bookings.filter((b) => b.status === 'tentative' && b.date >= today()).length

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img src="/logo-light.png" alt="Baithak Restaurant and Banquets" />
          <small>Hall bookings</small>
        </div>
        <nav className="nav">
          <div className="section">Bookings</div>
          <NavLink to="/" end>Check a date</NavLink>
          <NavLink to="/day">Day board</NavLink>
          <NavLink to="/week">Week grid</NavLink>
          {canApprove(session.role) && (
            <>
              <div className="section">Manage</div>
              <NavLink to="/approvals">Approvals {pending > 0 && <span className="count">{pending}</span>}</NavLink>
              <NavLink to="/dashboard">Dashboard</NavLink>
            </>
          )}
          {isAdmin(session.role) && (
            <>
              <div className="section">Settings</div>
              <NavLink to="/settings/halls">Halls</NavLink>
              <NavLink to="/settings/slots">Slots and holds</NavLink>
              <NavLink to="/settings/staff">Staff and roles</NavLink>
            </>
          )}
        </nav>
        <div className="me">
          <strong>{session.name}</strong>
          <span>{session.role}</span>
          <button onClick={logout}>Log out</button>
        </div>
      </aside>
      <main className="main">
        {error && <div className="card" style={{ borderColor: '#efc2c2', marginBottom: 20 }}><p className="error-text">Can't reach the booking server: {error}</p></div>}
        <Outlet />
      </main>
    </div>
  )
}
