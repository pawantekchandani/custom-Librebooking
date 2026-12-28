// Loads the new version of the app after a deploy, so an open page does not stay on the old one.

const CHECK_MS = 60_000
const TRIED_KEY = 'baithak.updatedTo'
const appScript = (html: Document) => html.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]')?.getAttribute('src') ?? ''

/** True while a reload could lose something: an open dialog, a field in use, or a settings page (its forms are not dialogs). */
const busy = () =>
  document.querySelector('[role="dialog"]') !== null ||
  !!document.activeElement?.matches('input, textarea, select') ||
  location.pathname.startsWith('/settings')

async function check(current: string) {
  if (document.hidden || busy()) return
  try {
    const page = await fetch('/index.html', { cache: 'no-store' })
    if (!page.ok) return
    const latest = appScript(new DOMParser().parseFromString(await page.text(), 'text/html'))
    // One reload per version, so a page that keeps coming back old cannot reload forever.
    if (!latest || latest === current || sessionStorage.getItem(TRIED_KEY) === latest) return
    // During a deploy the new page can be there before its script. The server then answers with the page itself.
    const script = await fetch(latest, { method: 'HEAD', cache: 'no-store' })
    if (!script.ok || !script.headers.get('Content-Type')?.includes('javascript')) return
    if (busy()) return // A form was opened in the meantime.
    sessionStorage.setItem(TRIED_KEY, latest)
    location.reload()
  } catch {
    // No internet. The next check tries again.
  }
}

export function startAutoUpdate() {
  const current = appScript(document)
  if (!current) return // The development server has no built script.
  setInterval(() => void check(current), CHECK_MS)
  document.addEventListener('visibilitychange', () => void check(current))
}
