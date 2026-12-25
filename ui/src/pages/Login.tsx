import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth'

export function Login() {
  const { login } = useAuth()
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!u || !p) return setErr('Enter your username and password.')
    setBusy(true)
    setErr('')
    try {
      await login(u, p)
    } catch (e) {
      setErr((e as Error).message.includes('401') ? 'Wrong username or password.' : (e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="login">
      <section className="art">
        <img src="/logo-light.png" alt="Baithak Restaurant and Banquets" />
        <div>
          <h1>Every celebration,<br /><em>one clear calendar.</em></h1>
          <p>See which hall is free, tentative or confirmed while the customer is still with you.</p>
        </div>
        <div className="halls">
          <span>Baithak</span><span>Silver</span><span>Diamond</span><span>Cuba</span><span>Outdoor</span>
        </div>
      </section>
      <form onSubmit={submit} noValidate>
        <img src="/logo-dark.png" alt="" style={{ width: 150, marginBottom: 8 }} />
        <h1 style={{ fontSize: 28 }}>Log in</h1>
        <div className="field"><label htmlFor="u">Username</label><input id="u" className="input" value={u} onChange={(e) => { setU(e.target.value); setErr('') }} autoComplete="username" autoFocus /></div>
        <div className="field"><label htmlFor="p">Password</label><input id="p" className="input" type="password" value={p} onChange={(e) => { setP(e.target.value); setErr('') }} autoComplete="current-password" /></div>
        {err && <p className="error-text" role="alert">{err}</p>}
        <button className="btn primary" style={{ height: 52 }} disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
        <a href="/Web/forgot.php" style={{ textAlign: 'center' }}>Forgot password?</a>
      </form>
    </div>
  )
}
