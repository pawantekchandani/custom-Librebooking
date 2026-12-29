// Thin client for the LibreBooking REST API (served under /Web/Services on the same origin).

const BASE = '/Web/Services/index.php'
const SESSION_KEY = 'baithak.session'
export const TZ = 'Asia/Kolkata'
export const TZ_OFFSET = '+0530'
export const SCHEDULE_ID = 1
/** How many bookings (all but one tentative) one hall slot can hold. */
export const SLOT_LIMIT = 20
/** Customer mobile numbers per booking, with the main one. The server sends WhatsApp to at most this many. */
export const MAX_PHONES = 5
/** Order in which halls are shown on every page. The API does not return LibreBooking's own sort order. Other halls follow, by name. */
export const HALL_ORDER = ['Baithak', 'Silver', 'Diamond', 'Cuba', 'Outdoor']
const hallRank = (name: string) => (HALL_ORDER.includes(name) ? HALL_ORDER.indexOf(name) : HALL_ORDER.length)

export type Role = 'staff' | 'manager' | 'supervisor' | 'admin'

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

async function request<T>(method: string, path: string, body?: unknown, session = loadSession(), extra: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...extra }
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
  if (names.includes('Supervisors')) return 'supervisor'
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
    .sort((a, b) => hallRank(a.name) - hallRank(b.name) || a.name.localeCompare(b.name))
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
  // LibreBooking's own screens use this sort order; this app uses HALL_ORDER.
  const sortOrder = hallRank(hall.name) + 1
  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))
  const body = {
    name: hall.name,
    location: str(base.location) || 'Baithak Banquets',
    contact: str(base.contact),
    notes: str(base.notes),
    description: `Capacity ${hall.capacity} guests`,
    maxParticipants: hall.capacity,
    requiresApproval: false,
    allowMultiday: false,
    scheduleId: SCHEDULE_ID,
    autoAssignPermissions: true,
    sortOrder,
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
    // Many tentative bookings may share a slot; the server allows only one confirmed booking per slot.
    maxConcurrentReservations: SLOT_LIMIT,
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

export interface Payment {
  date: string // YYYY-MM-DD the advance was received
  amount: number
  by: string // who recorded it
  mode: PayMode | '' // '' on payments recorded before modes existed
}

export const PAY_MODES = ['Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque'] as const
export type PayMode = (typeof PAY_MODES)[number]
const payModeOf = (v: string | undefined): PayMode | '' => (PAY_MODES as readonly string[]).includes(v ?? '') ? (v as PayMode) : ''

/** Per person: guests × per plate cost. Ala Carte: the total is not decided yet. '' on bookings made before pricing modes. */
export type PricingMode = 'Per person' | 'Ala Carte'
/** DJ and decoration: free, or charged on top of the booking. '' is no DJ, or the hall's default decoration; it costs nothing. */
export type AddOnMode = 'Complimentary' | 'Separate'
export const NO_DJ = 'No'
export const DEFAULT_DECO = 'Default'

export interface EditEntry {
  at: string // YYYY-MM-DD HH:MM (IST)
  by: string
  reason: string
}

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
  phone: string // the main number
  otherPhones: string[] // more customer numbers that also get the WhatsApp messages
  guests: number
  event: string
  pricing: PricingMode | ''
  plate: number // per plate cost, 0 unless the pricing is per person
  amount: number // guests × plate; on older bookings the hall amount typed by staff; 0 for Ala Carte
  dj: AddOnMode | ''
  djAmount: number // DJ price, 0 unless Separate
  deco: AddOnMode | ''
  decoAmount: number // decoration price, 0 unless Separate
  undecided: boolean // Ala Carte: the total shows as "Not Decided"
  total: number // amount + djAmount + decoAmount: what the customer pays in all; 0 while undecided
  payments: Payment[]
  advance: number // total of payments
  pending: number // confirmed bookings only: total not yet received
  notes: string // the customer sees these
  privateNotes: string // staff only, never sent to the customer
  bookedBy: string // LibreBooking owner of the reservation
  bookedById: string
  createdBy: string
  createdAt: string // YYYY-MM-DD HH:MM or '' for older bookings
  edits: EditEntry[]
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

/** The editable part of a booking, as written to the reservation description. */
export interface BookingDetails {
  customer: string
  phone: string // the main number
  otherPhones: string[] // more customer numbers that also get the WhatsApp messages
  guests: number
  event: string
  pricing: PricingMode | ''
  plate: number
  amount: number
  dj: AddOnMode | ''
  djAmount: number
  deco: AddOnMode | ''
  decoAmount: number
  payments: Payment[]
  notes: string // the customer sees these
  privateNotes: string // staff only, never sent to the customer
  createdBy: string
  createdAt: string
  edits: EditEntry[]
}

// Booking details live in the reservation description as "Key: value" lines, so the list
// endpoint returns everything in one call and LibreBooking's own screens still show them.
// "Payment" and "Edit" lines repeat; their parts are separated by " | ".
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' / ').replace(/\|/g, '/').trim()

export function parseDescription(desc: string | null): { fields: Record<string, string>; payments: Payment[]; edits: EditEntry[]; created: { at: string; by: string } | null } {
  const fields: Record<string, string> = {}
  const payments: Payment[] = []
  const edits: EditEntry[] = []
  let created: { at: string; by: string } | null = null
  for (const line of (desc ?? '').split('\n')) {
    const i = line.indexOf(':')
    if (i <= 0) continue
    const key = line.slice(0, i).trim()
    const value = line.slice(i + 1).trim()
    const parts = value.split('|').map((p) => p.trim())
    if (key === 'Payment') payments.push({ date: parts[0] ?? '', amount: Number(parts[1] ?? 0) || 0, by: parts[2] ?? '', mode: payModeOf(parts[3]) })
    else if (key === 'Edit') edits.push({ at: parts[0] ?? '', by: parts[1] ?? '', reason: parts.slice(2).join(' | ') })
    else if (key === 'Created') created = { at: parts[0] ?? '', by: parts[1] ?? '' }
    else fields[key] = value
  }
  return { fields, payments, edits, created }
}

// "DJ: Yes | 15000" is a separate price, "DJ: Complimentary" is free, "DJ: No" is no DJ. "Decoration: No" is the default decoration;
// this text stays as it is, because the server refuses a payment that changes any other line of an older booking.
const addOnLine = (key: string, mode: AddOnMode | '', price: number) => `${key}: ${mode === 'Separate' ? `Yes | ${price}` : mode || 'No'}`
function addOnOf(value: string | undefined): [AddOnMode | '', number] {
  const [word, price] = (value ?? '').split('|').map((x) => x.trim())
  return word === 'Yes' ? ['Separate', Number(price) || 0] : [word === 'Complimentary' ? word : '', 0]
}

export function buildDescription(d: BookingDetails): string {
  const total = d.payments.reduce((a, p) => a + p.amount, 0)
  const lines = [
    `Customer: ${oneLine(d.customer)}`,
    `Phone: ${d.phone}`,
    `Guests: ${d.guests}`,
    `Event: ${oneLine(d.event)}`,
  ]
  if (d.otherPhones.length) lines.push(`Other phones: ${d.otherPhones.join(', ')}`)
  // The server reads "Pricing mode", "Amount", "DJ" and "Decoration" for the messages and the Google Sheet.
  if (d.pricing) lines.push(`Pricing mode: ${d.pricing}`)
  if (d.plate > 0) lines.push(`Per plate cost: ${d.plate}`)
  if (d.amount > 0) lines.push(`Amount: ${d.amount}`)
  lines.push(addOnLine('DJ', d.dj, d.djAmount))
  lines.push(addOnLine('Decoration', d.deco, d.decoAmount))
  lines.push(`Advance: ${total}`)
  if (d.notes.trim()) lines.push(`Notes: ${oneLine(d.notes)}`)
  // The server relies on this exact key to keep private notes away from the customer.
  if (d.privateNotes.trim()) lines.push(`Private notes: ${oneLine(d.privateNotes)}`)
  // Older bookings have no Created line; their creator comes from LibreBooking and is not written here.
  if (d.createdBy && d.createdAt) lines.push(`Created: ${d.createdAt} | ${oneLine(d.createdBy)}`)
  for (const p of d.payments) lines.push(`Payment: ${p.date} | ${p.amount} | ${oneLine(p.by)}${p.mode ? ` | ${p.mode}` : ''}`)
  for (const e of d.edits) lines.push(`Edit: ${e.at} | ${oneLine(e.by)} | ${oneLine(e.reason)}`)
  return lines.join('\n')
}

const istDate = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const istTime = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })

/** Current IST time as "YYYY-MM-DD HH:MM". */
export function nowStamp(): string {
  const n = new Date()
  return `${istDate.format(n)} ${istTime.format(n)}`
}

function toBooking(r: RawReservation): Booking {
  const s = new Date(r.startDate)
  const e = new Date(r.endDate)
  const { fields: d, payments: listed, edits, created } = parseDescription(r.description)
  const bookedBy = `${r.firstName} ${r.lastName}`.trim()
  // Older bookings have only a total "Advance" line and no dated payments.
  const legacy = Number(d['Advance'] ?? 0)
  const payments = listed.length ? listed : legacy > 0 ? [{ date: '', amount: legacy, by: '', mode: '' as const }] : []
  const advance = payments.reduce((a, p) => a + p.amount, 0)
  const amount = Number(d['Amount'] ?? 0) || 0
  const [dj, djAmount] = addOnOf(d['DJ'])
  const [deco, decoAmount] = addOnOf(d['Decoration'])
  const mode = d['Pricing mode']
  const pricing = mode === 'Per person' || mode === 'Ala Carte' ? mode : ''
  const undecided = pricing === 'Ala Carte'
  const total = undecided ? 0 : amount + djAmount + decoAmount
  return {
    ref: r.referenceNumber,
    hallId: String(r.resourceId),
    hallName: r.resourceName,
    date: istDate.format(s),
    start: istTime.format(s),
    end: istTime.format(e),
    title: r.title,
    // Business rule: a booking is confirmed once any advance is received, tentative until then.
    status: advance > 0 ? 'confirmed' : 'tentative',
    customer: d['Customer'] ?? r.title,
    phone: d['Phone'] ?? '',
    otherPhones: (d['Other phones'] ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    guests: Number(d['Guests'] ?? 0),
    event: d['Event'] ?? '',
    pricing,
    plate: Number(d['Per plate cost'] ?? 0) || 0,
    amount,
    dj,
    djAmount,
    deco,
    decoAmount,
    undecided,
    total,
    payments,
    advance,
    pending: advance > 0 ? Math.max(total - advance, 0) : 0,
    notes: d['Notes'] ?? '',
    privateNotes: d['Private notes'] ?? '',
    bookedBy,
    bookedById: String(r.userId),
    createdBy: created?.by || bookedBy,
    createdAt: created?.at ?? '',
    edits,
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
  phone: string // the main number
  otherPhones: string[] // more customer numbers that also get the WhatsApp messages
  guests: number
  event: string
  pricing: PricingMode | ''
  plate: number
  amount: number
  dj: AddOnMode | ''
  djAmount: number
  deco: AddOnMode | ''
  decoAmount: number
  payments: Payment[]
  notes: string // the customer sees these
  privateNotes: string // staff only, never sent to the customer
}

// ---------- Files attached to a booking ----------

export interface BookingFile {
  id: number
  name: string
  extension: string
  size: number
  uploadedBy: string
  uploadedAt: string
}

export const FILE_TYPES = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'doc', 'docx', 'xls', 'xlsx', 'txt']
export const MAX_FILE_BYTES = 10 * 1024 * 1024

/** Checks a chosen file before upload. Returns an error text or ''. */
export function fileError(f: File): string {
  const ext = f.name.split('.').pop()?.toLowerCase() ?? ''
  if (!FILE_TYPES.includes(ext)) return `${f.name}: this file type is not allowed. Allowed: ${FILE_TYPES.join(', ')}.`
  if (f.size > MAX_FILE_BYTES) return `${f.name}: a file can be at most 10 MB.`
  if (f.size === 0) return `${f.name}: the file is empty.`
  return ''
}

export async function getFiles(ref: string): Promise<BookingFile[]> {
  return (await request<{ files: BookingFile[] }>('GET', `/BaithakFiles/${ref}`)).files
}

/** Uploads one file as a normal form upload. The server refuses large JSON bodies. */
export async function uploadFile(ref: string, f: File): Promise<BookingFile[]> {
  const session = loadSession()
  const form = new FormData()
  form.append('file', f, f.name)
  const res = await fetch(`${BASE}/BaithakFiles/${ref}`, {
    method: 'POST',
    headers: session ? { 'X-Booked-SessionToken': session.token, 'X-Booked-UserId': session.userId } : {},
    body: form,
  })
  const data = safeJson(await res.text()) as { files?: BookingFile[]; errors?: string[] }
  if (res.status === 401) {
    onUnauthorized()
    throw new ApiError(401, 'Your session expired. Log in again.')
  }
  if (!res.ok) throw new ApiError(res.status, data.errors?.join(' ') || `${f.name} could not be uploaded.`)
  return data.files ?? []
}

export async function deleteFile(ref: string, id: number): Promise<BookingFile[]> {
  return (await request<{ files: BookingFile[] }>('DELETE', `/BaithakFiles/${ref}/${id}`)).files
}

export interface ReportPdf {
  subtitle: string
  columns: { label: string; number: boolean; long: boolean }[]
  rows: (string | number)[][]
}

/** The report as a PDF, made by the server. Admin only. */
export async function reportPdf(report: ReportPdf): Promise<Blob> {
  const session = loadSession()
  const form = new FormData()
  form.append('report', new Blob([JSON.stringify(report)], { type: 'application/json' }), 'report.json')
  const res = await fetch(`${BASE}/BaithakReportPdf/`, {
    method: 'POST',
    headers: session ? { 'X-Booked-SessionToken': session.token, 'X-Booked-UserId': session.userId } : {},
    body: form,
  })
  if (res.status === 401) {
    onUnauthorized()
    throw new ApiError(401, 'Your session expired. Log in again.')
  }
  if (!res.ok || res.headers.get('Content-Type') !== 'application/pdf') {
    const data = safeJson(await res.text()) as { errors?: string[] }
    throw new ApiError(res.status, data.errors?.join(' ') || 'The PDF could not be made.')
  }
  return res.blob()
}

const VIEWABLE = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'txt']

/** Opens a file in a new tab (PDF, photos, text) or downloads it (Word, Excel, HEIC). */
export async function openFile(ref: string, file: BookingFile) {
  const viewable = VIEWABLE.includes(file.extension)
  // Open the tab now, before the download, so phone browsers do not block it as a pop-up.
  const tab = viewable ? window.open('', '_blank') : null
  const session = loadSession()
  const res = await fetch(`${BASE}/BaithakFiles/${ref}/${file.id}`, {
    headers: session ? { 'X-Booked-SessionToken': session.token, 'X-Booked-UserId': session.userId } : {},
  })
  if (!res.ok) {
    tab?.close()
    if (res.status === 401) onUnauthorized()
    throw new ApiError(res.status, 'The file could not be opened.')
  }
  const url = URL.createObjectURL(await res.blob())
  if (tab) {
    tab.location.href = url
  } else {
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    a.click()
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** One press of a save button. The server and the app log its times (BaithakSaveLog.php). */
export interface SaveClick {
  kind: 'new' | 'edit' | 'payment' | 'cancel'
  at: number // the user's clock
  start: number // performance.now(), for the waiting times
  reply: number // milliseconds until the server's reply
}

export const saveClick = (kind: SaveClick['kind']): SaveClick => ({ kind, at: Date.now(), start: performance.now(), reply: 0 })

/** A save request that carries the click time and measures the wait for the reply. */
async function timed<T>(click: SaveClick, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
  const data = await request<T>(method, path, body, loadSession(), { 'X-Baithak-Save': `${click.kind};${click.at}`, ...extra })
  click.reply = Math.round(performance.now() - click.start)
  return data
}

/** Reports the waiting times when the form closes. The user does not wait for this, and a failure does not matter. */
export function logSave(click: SaveClick, ref: string, files = 0) {
  const closed = Math.round(performance.now() - click.start)
  void request('POST', `/BaithakSaveLog/${ref}`, { kind: click.kind, clicked: click.at, reply: click.reply, closed, files }).catch(() => {})
}

/** A booking as it was just saved, so the screen can show it before the list is loaded again. DataProvider fills in the hall name. */
function savedBooking(ref: string, place: Placement, title: string, description: string, bookedBy: string, userId: string): Booking {
  return toBooking({
    referenceNumber: ref, startDate: `${place.date}T${place.start}:00+05:30`, endDate: `${place.date}T${place.end}:00+05:30`,
    firstName: bookedBy, lastName: '', resourceName: '', resourceId: place.hallId, title, description, requiresApproval: false, userId,
  })
}

/** filesToFollow holds back the WhatsApp message, so that it can be sent after the files are uploaded. */
export async function createBooking(b: NewBooking, session: Session, click: SaveClick, filesToFollow = false): Promise<Booking> {
  const title = `${b.event} - ${b.customer}`
  const description = buildDescription({ ...b, createdBy: session.name, createdAt: nowStamp(), edits: [] })
  const { referenceNumber } = await timed<{ referenceNumber: string }>(click, 'POST', '/Reservations/', {
    resourceId: Number(b.hallId),
    startDateTime: `${b.date}T${b.slot.start}:00${TZ_OFFSET}`,
    endDateTime: `${b.date}T${b.slot.end}:00${TZ_OFFSET}`,
    title,
    description,
    userId: Number(session.userId),
    termsAccepted: true,
    allowParticipation: false,
  }, filesToFollow ? { 'X-Baithak-Send-Later': '1' } : {})
  return savedBooking(referenceNumber, { hallId: b.hallId, date: b.date, start: b.slot.start, end: b.slot.end }, title, description, session.name, session.userId)
}

/** Sends the booking on WhatsApp to the customer and the staff. The server sends the ones with `retry` again by itself. */
export async function sendWhatsApp(ref: string): Promise<{ name: string; sent: boolean; retry: boolean }[]> {
  return (await request<{ results: { name: string; sent: boolean; retry: boolean }[] }>('POST', `/BaithakWhatsApp/${ref}`)).results
}

/** Where and when a booking is. Changing these moves the booking. */
export interface Placement {
  hallId: string
  date: string
  start: string
  end: string
}

/** Writes a booking back. Keeps the original owner, so "booked by" never changes. With internal, the customer gets no WhatsApp message. */
export async function saveBooking(b: Booking, place: Placement, details: BookingDetails, click: SaveClick, internal = false): Promise<Booking> {
  const title = `${details.event} - ${details.customer}`
  const description = buildDescription(details)
  await timed(click, 'POST', `/Reservations/${b.ref}?updateScope=this`, {
    resourceId: Number(place.hallId),
    startDateTime: `${place.date}T${place.start}:00${TZ_OFFSET}`,
    endDateTime: `${place.date}T${place.end}:00${TZ_OFFSET}`,
    title,
    description,
    userId: Number(b.bookedById),
    termsAccepted: true,
    allowParticipation: false,
  }, internal ? { 'X-Baithak-Internal': '1' } : {})
  return savedBooking(b.ref, place, title, description, b.bookedBy, b.bookedById)
}

const placementOf = (b: Booking): Placement => ({ hallId: b.hallId, date: b.date, start: b.start, end: b.end })
export const detailsOf = (b: Booking): BookingDetails => ({
  customer: b.customer, phone: b.phone, otherPhones: b.otherPhones, guests: b.guests, event: b.event, pricing: b.pricing, plate: b.plate, amount: b.amount, dj: b.dj, djAmount: b.djAmount, deco: b.deco, decoAmount: b.decoAmount, payments: b.payments,
  notes: b.notes, privateNotes: b.privateNotes, createdBy: b.createdBy, createdAt: b.createdAt, edits: b.edits,
})

/** Adds advance payments (one or more parts). Any total above zero makes the booking confirmed. */
export function addPayments(b: Booking, p: Payment[], click: SaveClick) {
  return saveBooking(b, placementOf(b), { ...detailsOf(b), payments: [...b.payments, ...p] }, click)
}

/** Full edit by a supervisor or admin. The reason is logged with who made the change and when. */
export function editBooking(b: Booking, place: Placement, details: Omit<BookingDetails, 'createdBy' | 'createdAt' | 'edits'>, by: string, reason: string, click: SaveClick, internal: boolean) {
  return saveBooking(b, place, {
    ...details,
    createdBy: b.createdBy,
    createdAt: b.createdAt,
    edits: [...b.edits, { at: nowStamp(), by, reason }],
  }, click, internal)
}

export function deleteBooking(ref: string, click: SaveClick) {
  return timed(click, 'DELETE', `/Reservations/${ref}`)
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
  const target: Record<string, boolean> = { Administrators: role === 'admin' || role === 'supervisor', Managers: role === 'manager', Supervisors: role === 'supervisor' }
  for (const g of groups.filter((x) => x.name in target)) {
    const members = new Set(await groupMembers(g.id))
    if (target[g.name]) members.add(Number(userId))
    else members.delete(Number(userId))
    await request('POST', `/Groups/${g.id}/Users`, { userIds: [...members] })
  }
}

export interface StaffNumber {
  name: string
  phone: string
  slack?: string // Slack member ID
}

export async function getSlackMembers(): Promise<{ id: string; name: string }[]> {
  return (await request<{ members: { id: string; name: string }[] }>('GET', '/BaithakStaffNumbers/slack')).members
}

/** The staff who get every booking on WhatsApp and Slack. Admin only. */
export async function getStaffNumbers(): Promise<StaffNumber[]> {
  return (await request<{ staff: StaffNumber[] }>('GET', '/BaithakStaffNumbers/')).staff
}

export async function saveStaffNumbers(staff: StaffNumber[]): Promise<StaffNumber[]> {
  return (await request<{ staff: StaffNumber[] }>('POST', '/BaithakStaffNumbers/', { staff })).staff
}

// ---------- API tokens (Baithak endpoints, admin only) ----------

export interface ApiToken {
  id: number
  name: string
  hint: string
  ownerId: number
  ownerName: string
  createdAt: string // ISO time in UTC
  expiresAt: string | null // null = never expires
  lastUsedAt: string | null
  useCount: number
  revokedAt: string | null
  revokedBy: string | null
  status: 'active' | 'expired' | 'revoked'
}

export interface ApiTokenLogEntry {
  at: string
  method: string
  path: string
  status: number
  ip: string
  summary: string
}

export const API_URL = new URL(BASE, window.location.origin).toString()

export async function getApiTokens(): Promise<ApiToken[]> {
  return (await request<{ tokens: ApiToken[] }>('GET', '/ApiTokens/')).tokens
}

/** Creates a token. expiresOn is YYYY-MM-DD, or '' for a token that never expires. The secret is returned only here. */
export async function createApiToken(name: string, expiresOn: string): Promise<{ token: ApiToken; secret: string }> {
  return request('POST', '/ApiTokens/', { name, expiresOn })
}

export async function revokeApiToken(id: number): Promise<void> {
  await request('POST', `/ApiTokens/${id}/Revoke`, {})
}

export async function getApiTokenLog(id: number): Promise<{ token: ApiToken; log: ApiTokenLogEntry[] }> {
  return request('GET', `/ApiTokens/${id}/Log`)
}
