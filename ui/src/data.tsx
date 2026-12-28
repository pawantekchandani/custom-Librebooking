import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
  /** Shows a saved booking (or, with null, removes a cancelled one) at once, and loads the list again in the background. */
  changed: (ref: string, saved: Booking | null) => void
  /** The main booking of a slot: the confirmed one, else the oldest tentative one. */
  find: (hallId: string, date: string, slot: Slot) => Booking | undefined
  /** Every booking of a slot, confirmed first, then tentative ones oldest first. */
  findAll: (hallId: string, date: string, slot: Slot) => Booking[]
}

const DataContext = createContext<DataState | null>(null)

export function DataProvider({ children }: { children: ReactNode }) {
  const [halls, setHalls] = useState<Hall[]>([])
  const [slots, setSlots] = useState<Slot[]>([])
  const [bookings, setBookings] = useState<Booking[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Counts loads and saves. A load that started before the latest one has old data and is dropped.
  const latest = useRef(0)

  const refresh = useCallback(async () => {
    const mine = ++latest.current
    try {
      const from = addDays(today(), -30)
      const [h, s, b] = await Promise.all([getHalls(), getSlots(), getBookings(from, addDays(today(), WINDOW_DAYS))])
      if (mine !== latest.current) return
      setHalls(h)
      setSlots(s)
      setBookings(b)
      setError('')
    } catch (e) {
      if (mine === latest.current) setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  const changed = useCallback((ref: string, saved: Booking | null) => {
    setBookings((list) => {
      const others = list.filter((b) => b.ref !== ref)
      return saved ? [...others, { ...saved, hallName: halls.find((h) => h.id === saved.hallId)?.name ?? '' }] : others
    })
    void refresh()
  }, [halls, refresh])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 60_000)
    return () => clearInterval(id)
  }, [refresh])

  const index = useMemo(() => {
    const m = new Map<string, Booking[]>()
    for (const b of bookings) {
      const k = `${b.hallId}|${b.date}|${b.start}`
      m.set(k, [...(m.get(k) ?? []), b])
    }
    for (const list of m.values()) {
      list.sort((a, b) => (a.status === b.status ? (a.createdAt || '').localeCompare(b.createdAt || '') : a.status === 'confirmed' ? -1 : 1))
    }
    return m
  }, [bookings])

  const findAll = useCallback((hallId: string, date: string, slot: Slot) => index.get(`${hallId}|${date}|${slot.start}`) ?? [], [index])
  const find = useCallback((hallId: string, date: string, slot: Slot) => findAll(hallId, date, slot)[0], [findAll])
  const activeHalls = useMemo(() => halls.filter((h) => h.statusId !== '0'), [halls])

  return (
    <DataContext.Provider value={{ halls, activeHalls, slots, bookings, loading, error, refresh, changed, find, findAll }}>
      {children}
    </DataContext.Provider>
  )
}

export function useData(): DataState {
  const ctx = useContext(DataContext)
  if (!ctx) throw new Error('useData must be used inside DataProvider')
  return ctx
}
