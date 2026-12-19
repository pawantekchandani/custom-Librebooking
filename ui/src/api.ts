// Thin client for the LibreBooking REST API (served under /Web/Services on the same origin).

const BASE = '/Web/Services/index.php'
const SESSION_KEY = 'baithak.session'
export const TZ = 'Asia/Kolkata'
export const TZ_OFFSET = '+0530'
export const SCHEDULE_ID = 1

export type Role = 'staff' | 'manager' | 'owner' | 'admin'

export interface Session {
  token: string
  userId: string
  name: string
  role: Role
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

export function loadSession(): Session | null {
  const raw = localStorage.getItem(SESSION_KEY)
  return raw ? (JSON.parse(raw) as Session) : null
}

export function saveSession(s: Session | null) {
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s))
  else localStorage.removeItem(SESSION_KEY)
}

async function request<T>(method: string, path: string, body?: unknown, session = loadSession()): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (session) {
    headers['X-Booked-SessionToken'] = session.token
    headers['X-Booked-UserId'] = session.userId
  }
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  const data = text ? safeJson(text) : {}
  if (res.status === 401) {
    onUnauthorized()
    throw new ApiError(401, 'Your session expired. Log in again.')
  }
  const errors = (data as { errors?: string[] })?.errors
  if (!res.ok || (errors && errors.length)) {
    const msg = errors?.join(' ') || (data as { message?: string })?.message || text || res.statusText
    throw new ApiError(res.status, msg)
  }
  return data as T
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return { message: text }
  }
}

// ---------- Auth ----------

interface AuthResponse {
  sessionToken: string
  userId: string
  isAuthenticated: boolean
}

interface UserResponse {
  id: string
  userName: string
  firstName: string
  lastName: string
  emailAddress: string
  groups: { id: string; name: string }[] | null
}

export function roleFromGroups(groups: { name: string }[] | null | undefined): Role {
  const names = (groups ?? []).map((g) => g.name)
  if (names.includes('Owners')) return 'owner'
  if (names.includes('Administrators')) return 'admin'
  if (names.includes('Managers')) return 'manager'
  return 'staff'
}

export async function login(username: string, password: string): Promise<Session> {
  const auth = await request<AuthResponse>('POST', '/Authentication/Authenticate', { username, password }, null)
  if (!auth.isAuthenticated) throw new ApiError(401, 'Wrong username or password.')
  const temp: Session = { token: auth.sessionToken, userId: String(auth.userId), name: username, role: 'staff' }
  const user = await request<UserResponse>('GET', `/Users/${auth.userId}`, undefined, temp)
  const session: Session = {
    ...temp,
    name: `${user.firstName} ${user.lastName}`.trim() || user.userName,
    role: roleFromGroups(user.groups),
  }
  saveSession(session)
  return session
}

export async function logout() {
  const s = loadSession()
  saveSession(null)
  if (s) {
    await request('POST', '/Authentication/SignOut', { userId: s.userId, sessionToken: s.token }, s).catch(() => {})
  }
}

// ---------- Halls ----------

export interface Hall {
  id: string
  name: string
  capacity: number
  statusId: string // 1 available, 2 unavailable, 0 hidden
  description: string
}

interface RawResource {
  resourceId: string
  name: string
  maxParticipants: string | number | null
  statusId: string
  description: string | null
  sortOrder?: string | number
}

export async function getHalls(): Promise<Hall[]> {
  const data = await request<{ resources: RawResource[] | null }>('GET', '/Resources/')
  return (data.resources ?? [])
    .sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0))
    .map((r) => ({
      id: String(r.resourceId),
      name: r.name,
      capacity: Number(r.maxParticipants ?? 0),
      statusId: String(r.statusId),
      description: r.description ?? '',
    }))
}

// LibreBooking 8 needs the whole resource on update, so read it first and change only our fields.
export async function saveHall(hall: { id?: string; name: string; capacity: number; statusId: string }) {
  const base = hall.id ? await request<Record<string, unknown>>('GET', `/Resources/${hall.id}`) : {}
  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))
  const body = {
    name: hall.name,
    location: str(base.location) || 'Baithak Banquets',
    contact: str(base.contact),
    notes: str(base.notes),
    description: `Capacity ${hall.capacity} guests`,
    maxParticipants: hall.capacity,
    requiresApproval: true,
    allowMultiday: false,
    scheduleId: SCHEDULE_ID,
    autoAssignPermissions: true,
    sortOrder: Number(base.sortOrder ?? 99),
    statusId: Number(hall.statusId),
    statusReasonId: null,
    minLength: '',
    maxLength: '',
    minNotice: '',
    maxNotice: '',
    minNoticeAdd: '',
    minNoticeUpdate: '',
    minNoticeDelete: '',
    adminGroupId: base.adminGroupId ? Number(base.adminGroupId) : null,
    autoReleaseMinutes: null,
    requiresCheckIn: false,
    creditsPerSlot: 0,
    peakCreditsPerSlot: 0,
    maxConcurrentReservations: 1,
    bufferTime: '',
    groupIds: [],
    icsUrl: '',
    typeId: null,
    customAttributes: [],
  }
  return request('POST', hall.id ? `/Resources/${hall.id}` : '/Resources/', body)
}

// ---------- Slots ----------

export interface Slot {
  label: string // Lunch, Dinner
  start: string // HH:MM
  end: string
}

interface RawPeriod {
  label: string
  startTime: string
  endTime: string
  isReservable: boolean
}

export async function getSlots(): Promise<Slot[]> {
  const data = await request<{ periods: RawPeriod[][] }>('GET', `/Schedules/${SCHEDULE_ID}`)
  const firstDay = data.periods?.[0] ?? []
  return firstDay
    .filter((p) => p.isReservable)
    .map((p) => ({ label: p.label, start: p.startTime.slice(0, 5), end: p.endTime.slice(0, 5) }))
}

// ---------- Bookings ----------

export type Status = 'tentative' | 'confirmed'

export interface Booking {
  ref: string
  hallId: string
  hallName: string
  date: string // YYYY-MM-DD in IST
  start: string // HH:MM in IST
  end: string
  title: string
  status: Status
  customer: string
  phone: string
  guests: number
  event: string
  advance: number
  holdUntil: string // YYYY-MM-DD or ''
  notes: string
  bookedBy: string
  bookedById: string
}

interface RawReservation {
  referenceNumber: string
  startDate: string
  endDate: string
  firstName: string
  lastName: string
  resourceName: string
  resourceId: string
  title: string
  description: string | null
  requiresApproval: boolean
  userId: string
}

const FIELDS = ['Customer', 'Phone', 'Guests', 'Event', 'Advance', 'Hold until', 'Notes'] as const

// Booking details live in the reservation description as "Key: value" lines, so the
// list endpoint returns everything in one call and LibreBooking's own screens still show them.
export function parseDescription(desc: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of (desc ?? '').split('\n')) {
    const i = line.indexOf(':')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

export function buildDescription(f: Partial<Record<(typeof FIELDS)[number], string | number>>): string {
  return FIELDS.filter((k) => f[k] !== undefined && f[k] !== '')
    .map((k) => `${k}: ${f[k]}`)
    .join('\n')
}

const istDate = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const istTime = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })

function toBooking(r: RawReservation): Booking {
  const s = new Date(r.startDate)
  const e = new Date(r.endDate)
  const d = parseDescription(r.description)
  return {
    ref: r.referenceNumber,
    hallId: String(r.resourceId),
    hallName: r.resourceName,
    date: istDate.format(s),
    start: istTime.format(s),
    end: istTime.format(e),
    title: r.title,
    // Business rule: a booking is confirmed once any advance is received, tentative until then.
    status: Number(d['Advance'] ?? 0) > 0 ? 'confirmed' : 'tentative',
    customer: d['Customer'] ?? r.title,
    phone: d['Phone'] ?? '',
    guests: Number(d['Guests'] ?? 0),
    event: d['Event'] ?? '',
    advance: Number(d['Advance'] ?? 0),
    holdUntil: d['Hold until'] ?? '',
    notes: d['Notes'] ?? '',
    bookedBy: `${r.firstName} ${r.lastName}`.trim(),
    bookedById: String(r.userId),
  }
}

export async function getBookings(from: string, to: string): Promise<Booking[]> {
  const q = new URLSearchParams({
    scheduleId: String(SCHEDULE_ID),
    startDateTime: `${from}T00:00:00${TZ_OFFSET}`,
    endDateTime: `${to}T23:59:59${TZ_OFFSET}`,
  })
  const data = await request<{ reservations: RawReservation[] | null }>('GET', `/Reservations/?${q}`)
  return (data.reservations ?? []).map(toBooking)
}

export interface NewBooking {
  hallId: string
  date: string
  slot: Slot
  customer: string
  phone: string
  guests: number
  event: string
  advance: number
  holdUntil: string
  notes: string
}

export async function createBooking(b: NewBooking, session: Session) {
  return request<{ referenceNumber: string; isPendingApproval: boolean }>('POST', '/Reservations/', {
    resourceId: Number(b.hallId),
    startDateTime: `${b.date}T${b.slot.start}:00${TZ_OFFSET}`,
    endDateTime: `${b.date}T${b.slot.end}:00${TZ_OFFSET}`,
    title: `${b.event} - ${b.customer}`,
    description: buildDescription({
      Customer: b.customer,
      Phone: b.phone,
      Guests: b.guests,
      Event: b.event,
      Advance: b.advance,
      'Hold until': b.holdUntil,
      Notes: b.notes,
    }),
    userId: Number(session.userId),
    termsAccepted: true,
    allowParticipation: false,
  })
}

/** Records the advance on a booking. Any amount above zero makes it confirmed. */
export async function recordPayment(b: Booking, amount: number) {
  return request('POST', `/Reservations/${b.ref}?updateScope=this`, {
    resourceId: Number(b.hallId),
    startDateTime: `${b.date}T${b.start}:00${TZ_OFFSET}`,
    endDateTime: `${b.date}T${b.end}:00${TZ_OFFSET}`,
    title: b.title,
    description: buildDescription({
      Customer: b.customer,
      Phone: b.phone,
      Guests: b.guests,
      Event: b.event,
      Advance: amount,
      Notes: b.notes,
    }),
    userId: Number(b.bookedById),
    termsAccepted: true,
    allowParticipation: false,
  })
}

export function deleteBooking(ref: string) {
  return request('DELETE', `/Reservations/${ref}`)
}

// ---------- Staff ----------

export interface StaffUser {
  id: string
  userName: string
  name: string
  email: string
  role: Role
}

export async function getStaff(): Promise<StaffUser[]> {
  const list = await request<{ users: { id: string }[] | null }>('GET', '/Users/')
  const users = await Promise.all((list.users ?? []).map((u) => request<UserResponse>('GET', `/Users/${u.id}`)))
  return users.map((u) => ({
    id: String(u.id),
    userName: u.userName,
    name: `${u.firstName} ${u.lastName}`.trim(),
    email: u.emailAddress,
    role: roleFromGroups(u.groups),
  }))
}

interface Group {
  id: string
  name: string
}

async function groupMembers(groupId: string): Promise<number[]> {
  const g = await request<{ users: string[] | null }>('GET', `/Groups/${groupId}`)
  // users come back as links like ".../Users/3"
  return (g.users ?? []).map((u) => Number(String(u).split('/').pop()))
}

export async function setRole(userId: string, role: Role) {
  const groups = (await request<{ groups: Group[] | null }>('GET', '/Groups/')).groups ?? []
  const target: Record<string, boolean> = { Administrators: role === 'admin' || role === 'owner', Managers: role === 'manager', Owners: role === 'owner' }
  for (const g of groups.filter((x) => x.name in target)) {
    const members = new Set(await groupMembers(g.id))
    if (target[g.name]) members.add(Number(userId))
    else members.delete(Number(userId))
    await request('POST', `/Groups/${g.id}/Users`, { userIds: [...members] })
  }
}
