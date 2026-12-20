import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { canManage, isAdmin, useAuth, useSession } from '../auth'
import { useData } from '../data'
import { today } from '../dates'

export function Layout() {
  const session = useSession()
  const { logout } = useAuth()
  const { bookings, error } = useData()
  const { pathname } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const pending = bookings.filter((b) => b.status === 'tentative' && b.date >= today()).length

  // On phones the menu is a drop-down panel; close it after every page change.
  useEffect(() => setMenuOpen(false), [pathname])

  return (
    <div className="app">
      <aside className={`sidebar${menuOpen ? ' open' : ''}`}>
        <div className="brand">
          <img src="/logo-light.png" alt="Baithak Restaurant and Banquets" />
          <small>Hall bookings</small>
          <button className="menu-btn" onClick={() => setMenuOpen(!menuOpen)} aria-expanded={menuOpen} aria-label={menuOpen ? 'Close menu' : 'Open menu'}>
            {pending > 0 && canManage(session.role) && !menuOpen && <span className="count">{pending}</span>}
            <span className="bars" aria-hidden="true">{menuOpen ? '✕' : '☰'}</span>
          </button>
        </div>
        <div className="menu-panel">
          <nav className="nav">
            <div className="section">Bookings</div>
            <NavLink to="/" end>Check a date</NavLink>
            <NavLink to="/day">Day board</NavLink>
            <NavLink to="/week">Week grid</NavLink>
            {canManage(session.role) && (
              <>
                <div className="section">Manage</div>
                <NavLink to="/approvals">Approvals {pending > 0 && <span className="count">{pending}</span>}</NavLink>
                {isAdmin(session.role) && <NavLink to="/dashboard">Dashboard</NavLink>}
                <NavLink to="/report">Booking report</NavLink>
              </>
            )}
            {isAdmin(session.role) && (
              <>
                <div className="section">Settings</div>
                <NavLink to="/settings/halls">Halls</NavLink>
                <NavLink to="/settings/slots">Slots and holds</NavLink>
                <NavLink to="/settings/staff">Staff and roles</NavLink>
                <NavLink to="/settings/api-tokens">API tokens</NavLink>
              </>
            )}
          </nav>
          <div className="me">
            <strong>{session.name}</strong>
            <span>{session.role}</span>
            <button onClick={logout}>Log out</button>
          </div>
        </div>
      </aside>
      {menuOpen && <div className="menu-scrim" onClick={() => setMenuOpen(false)} />}
      <main className="main">
        {error && <div className="card" style={{ borderColor: '#efc2c2', marginBottom: 20 }}><p className="error-text">Can't reach the booking server: {error}</p></div>}
        <Outlet />
      </main>
    </div>
  )
}
