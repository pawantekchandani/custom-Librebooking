import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { getBookings, getHalls, getSlots, type Booking, type Hall, type Slot } from './api'
import { addDays, today } from './dates'

// Shared data: halls, slots and bookings for a rolling window, refreshed after every change.

export const WINDOW_DAYS = 90

interface DataState {
  halls: Hall[]
  activeHalls: Hall[]
  slots: Slot[]
  bookings: Booking[]
  loading: boolean
  error: string
  refresh: () => Promise<void>
  find: (hallId: string, date: string, slot: Slot) => Booking | undefined
}

const DataContext = createContext<DataState | null>(null)

export function DataProvider({ children }: { children: ReactNode }) {
  const [halls, setHalls] = useState<Hall[]>([])
  const [slots, setSlots] = useState<Slot[]>([])
  const [bookings, setBookings] = useState<Booking[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const from = addDays(today(), -30)
      const [h, s, b] = await Promise.all([getHalls(), getSlots(), getBookings(from, addDays(today(), WINDOW_DAYS))])
      setHalls(h)
      setSlots(s)
      setBookings(b)
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 60_000)
    return () => clearInterval(id)
  }, [refresh])

  const index = useMemo(() => {
    const m = new Map<string, Booking>()
    for (const b of bookings) m.set(`${b.hallId}|${b.date}|${b.start}`, b)
    return m
  }, [bookings])

  const find = useCallback((hallId: string, date: string, slot: Slot) => index.get(`${hallId}|${date}|${slot.start}`), [index])
  const activeHalls = useMemo(() => halls.filter((h) => h.statusId !== '0'), [halls])

  return (
    <DataContext.Provider value={{ halls, activeHalls, slots, bookings, loading, error, refresh, find }}>
      {children}
    </DataContext.Provider>
  )
}

export function useData(): DataState {
  const ctx = useContext(DataContext)
  if (!ctx) throw new Error('useData must be used inside DataProvider')
  return ctx
}
