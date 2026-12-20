import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { loadSession, login as apiLogin, logout as apiLogout, saveSession, setUnauthorizedHandler, type Role, type Session } from './api'

interface AuthState {
  session: Session | null
  login: (u: string, p: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(loadSession)

  useEffect(() => {
    setUnauthorizedHandler(() => {
      saveSession(null)
      setSession(null)
    })
  }, [])

  const login = useCallback(async (u: string, p: string) => {
    setSession(await apiLogin(u, p))
  }, [])

  const logout = useCallback(async () => {
    await apiLogout()
    setSession(null)
  }, [])

  return <AuthContext.Provider value={{ session, login, logout }}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}

export function useSession(): Session {
  const { session } = useAuth()
  if (!session) throw new Error('No session')
  return session
}

/** Can record payments on any booking, and release or cancel any booking. */
export const canApprove = (role: Role) => role === 'manager' || role === 'admin' || role === 'supervisor'
/** Can edit any booking (with a reason that is logged). */
export const canEdit = (role: Role) => role === 'supervisor' || role === 'admin'
/** Sees Approvals, Dashboard and Report. */
export const canManage = (role: Role) => role === 'manager' || role === 'admin' || role === 'supervisor'
/** Only the admin sees sales totals (dashboard) and settings. Supervisors are employees. */
export const isAdmin = (role: Role) => role === 'admin'
