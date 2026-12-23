import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { API_URL, createApiToken, getApiTokenLog, getApiTokens, revokeApiToken, type ApiToken, type ApiTokenLogEntry } from '../api'
import { DateInput, Modal, useToast } from '../components/ui'
import { addDays, fmtInstant, fmtShort, today } from '../dates'

const EXPIRY: { id: string; label: string; days: number | null }[] = [
  { id: 'never', label: 'Never expires', days: null },
  { id: '7', label: '7 days', days: 7 },
  { id: '30', label: '30 days', days: 30 },
  { id: '90', label: '90 days', days: 90 },
  { id: '365', label: '1 year', days: 365 },
  { id: 'custom', label: 'Pick a date', days: null },
]

const STATUS_CLASS: Record<ApiToken['status'], string> = { active: 'free', expired: 'tentative', revoked: 'danger' }

export function ApiTokens() {
  const toast = useToast()
  const [tokens, setTokens] = useState<ApiToken[] | null>(null)
  const [err, setErr] = useState('')
  const [creating, setCreating] = useState(false)
  const [secret, setSecret] = useState<{ token: ApiToken; secret: string } | null>(null)
  const [activity, setActivity] = useState<ApiToken | null>(null)
  const [revoke, setRevoke] = useState<ApiToken | null>(null)

  const load = useCallback(async () => {
    try {
      setTokens(await getApiTokens())
      setErr('')
    } catch (e) {
      setErr((e as Error).message)
    }
  }, [])
  useEffect(() => { load() }, [load])

  async function doRevoke(t: ApiToken) {
    try {
      await revokeApiToken(t.id)
      toast(`Token "${t.name}" is revoked. It stops working now.`)
      setRevoke(null)
      load()
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>API tokens</h1>
          <p>Keys for other apps (Slack, sheets, scripts) to use the booking system. A token acts as the person who made it.</p>
        </div>
        <button className="btn gold" onClick={() => setCreating(true)}>New token</button>
      </div>
      {err && <p className="error-text" role="alert">{err}</p>}
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="report tokens">
          <thead>
            <tr><th>Name</th><th>Status</th><th>Made by</th><th>Expires</th><th>Last used</th><th>Uses</th><th /></tr>
          </thead>
          <tbody>
            {(tokens ?? []).map((t) => (
              <tr key={t.id}>
                <td data-label="Name"><b>{t.name}</b><div className="sub mono">{t.hint}</div></td>
                <td data-label="Status"><span className={`pill ${STATUS_CLASS[t.status]}`} style={{ textTransform: 'capitalize' }}>{t.status}</span>{t.revokedBy && <div className="sub">by {t.revokedBy}</div>}</td>
                <td data-label="Made by">{t.ownerName}<div className="sub">{fmtInstant(t.createdAt)}</div></td>
                <td data-label="Expires">{t.expiresAt ? fmtInstant(t.expiresAt) : 'Never'}</td>
                <td data-label="Last used">{t.lastUsedAt ? fmtInstant(t.lastUsedAt) : 'Not used yet'}</td>
                <td data-label="Uses">{t.useCount}</td>
                <td className="wide">
                  <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                    <button className="btn small" onClick={() => setActivity(t)}>Activity</button>
                    {t.status === 'active' && <button className="btn small danger" onClick={() => setRevoke(t)}>Revoke</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {tokens?.length === 0 && <div className="empty"><h3>No tokens yet</h3><p>Make one with "New token".</p></div>}
        {tokens === null && !err && <div className="empty">Loading tokens…</div>}
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <h3>How to use a token</h3>
        <p className="muted">Send it in the <code>X-Api-Token</code> header (or <code>Authorization: Bearer …</code>). API address: <code>{API_URL}</code></p>
        <pre className="code">{`curl -H "X-Api-Token: bk_..." "${API_URL}/Reservations/?startDateTime=${today()}T00:00:00%2B0530&endDateTime=${addDays(today(), 7)}T00:00:00%2B0530"`}</pre>
      </div>

      {creating && <CreateTokenDialog onClose={() => setCreating(false)} onCreated={(r) => { setCreating(false); setSecret(r); load() }} />}
      {secret && (
        <Modal title="Copy your new token" subtitle={secret.token.name} onClose={() => setSecret(null)} footer={<button className="btn primary" onClick={() => setSecret(null)}>I have copied it</button>}>
          <p>This is the only time the full token is shown. Store it somewhere safe, like a password manager.</p>
          <pre className="code secret">{secret.secret}</pre>
          <div><button className="btn" onClick={() => navigator.clipboard.writeText(secret.secret).then(() => toast('Token copied.'))}>Copy token</button></div>
          <p className="muted">{secret.token.expiresAt ? `It works until ${fmtInstant(secret.token.expiresAt)}.` : 'It never expires. Revoke it here when it is no longer needed.'}</p>
        </Modal>
      )}
      {revoke && (
        <Modal title={`Revoke "${revoke.name}"?`} onClose={() => setRevoke(null)} footer={<><button className="btn" onClick={() => setRevoke(null)}>Keep it</button><button className="btn danger" onClick={() => doRevoke(revoke)}>Yes, revoke</button></>}>
          <p>Any app using this token stops working at once. This cannot be undone. You can make a new token later.</p>
        </Modal>
      )}
      {activity && <ActivityDialog token={activity} onClose={() => setActivity(null)} />}
    </>
  )
}

function CreateTokenDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (r: { token: ApiToken; secret: string }) => void }) {
  const [name, setName] = useState('')
  const [expiry, setExpiry] = useState('never')
  const [custom, setCustom] = useState(addDays(today(), 30))
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const choice = EXPIRY.find((e) => e.id === expiry)!
  const expiresOn = expiry === 'custom' ? custom : choice.days ? addDays(today(), choice.days) : ''

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setErr('Give the token a name, like "Slack bot".')
    if (expiry === 'custom' && (!custom || custom < today())) return setErr('Pick today or a later date.')
    setBusy(true)
    try {
      onCreated(await createApiToken(name.trim(), expiresOn))
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title="New API token" onClose={onClose} footer={<><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn primary" type="submit" form="new-token" disabled={busy}>{busy ? 'Making…' : 'Make token'}</button></>}>
      <form id="new-token" onSubmit={submit} noValidate style={{ display: 'contents' }}>
        <div className="field"><label htmlFor="tn">Name (what uses it)</label><input id="tn" className="input" value={name} maxLength={100} onChange={(e) => { setName(e.target.value); setErr('') }} placeholder="Slack bot" autoFocus /></div>
        <div className="field">
          <label htmlFor="te">Expiry</label>
          <select id="te" className="input" value={expiry} onChange={(e) => { setExpiry(e.target.value); setErr('') }}>
            {EXPIRY.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </div>
        {expiry === 'custom' && <div className="field"><label htmlFor="td">Works until the end of</label><DateInput id="td" value={custom} min={today()} onChange={(e) => { setCustom(e.target.value); setErr('') }} /></div>}
        <p className="muted">{expiresOn ? `The token works until the end of ${fmtShort(expiresOn)}.` : 'The token works until someone revokes it.'} It can do everything you can do.</p>
        {err && <p className="error-text" role="alert">{err}</p>}
      </form>
    </Modal>
  )
}

function ActivityDialog({ token, onClose }: { token: ApiToken; onClose: () => void }) {
  const [log, setLog] = useState<ApiTokenLogEntry[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    getApiTokenLog(token.id).then((r) => setLog(r.log), (e) => setErr((e as Error).message))
  }, [token.id])

  return (
    <Modal title={`Activity: ${token.name}`} subtitle={`${token.useCount} successful uses · newest first (last 300 requests)`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      {err && <p className="error-text" role="alert">{err}</p>}
      {log === null && !err && <p className="muted">Loading…</p>}
      {log?.length === 0 && <p className="muted">This token has not been used yet.</p>}
      {log?.map((l, i) => (
        <div className="log-row edit" key={i}>
          <span><b className="mono">{l.method}</b> <span className="mono">{l.path}</span></span>
          <span className={l.status >= 400 ? 'error-text' : ''}>{l.status} · {fmtInstant(l.at)} · {l.ip}</span>
          {l.summary && <span className="muted">{l.summary}</span>}
        </div>
      ))}
    </Modal>
  )
}
