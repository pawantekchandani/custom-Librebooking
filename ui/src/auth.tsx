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

/** Can create, confirm, release or cancel bookings. Owners cannot. */
export const canApprove = (role: Role) => role === 'manager' || role === 'admin'
export const canBook = (role: Role) => role !== 'owner'
/** Sees Approvals and Dashboard (owners read-only). */
export const canManage = (role: Role) => role === 'manager' || role === 'admin' || role === 'owner'
export const isAdmin = (role: Role) => role === 'admin' || role === 'owner'
