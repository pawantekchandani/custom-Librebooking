import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider, canManage, isAdmin, useAuth } from './auth'
import { startAutoUpdate } from './autoUpdate'
import { BookingDialogsProvider } from './components/BookingDialogs'
import { Layout } from './components/Layout'
import { ToastProvider } from './components/ui'
import { DataProvider } from './data'
import './index.css'
import { Approvals } from './pages/Approvals'
import { Dashboard } from './pages/Dashboard'
import { DayBoard } from './pages/DayBoard'
import { Login } from './pages/Login'
import { QuickCheck } from './pages/QuickCheck'
import { SettingsHalls, SettingsSlots, SettingsStaff } from './pages/Settings'
import { ApiTokens } from './pages/ApiTokens'
import { Report } from './pages/Report'
import { WeekGrid } from './pages/WeekGrid'

function AppRoutes() {
  const { session } = useAuth()
  if (!session) return <Login />
  const manager = canManage(session.role)
  const admin = isAdmin(session.role)
  return (
    <DataProvider key={session.token}>
      <BookingDialogsProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<QuickCheck />} />
            <Route path="day" element={<DayBoard />} />
            <Route path="week" element={<WeekGrid />} />
            {manager && <Route path="approvals" element={<Approvals />} />}
            {admin && <Route path="dashboard" element={<Dashboard />} />}
            {manager && <Route path="report" element={<Report />} />}
            {admin && <Route path="settings/halls" element={<SettingsHalls />} />}
            {admin && <Route path="settings/slots" element={<SettingsSlots />} />}
            {admin && <Route path="settings/staff" element={<SettingsStaff />} />}
            {admin && <Route path="settings/api-tokens" element={<ApiTokens />} />}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BookingDialogsProvider>
    </DataProvider>
  )
}

startAutoUpdate()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <AppRoutes />
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
