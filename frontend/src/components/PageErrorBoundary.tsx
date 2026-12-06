import { Component, type ReactNode } from 'react'

const STALE = /dynamically imported module|Importing a module script failed|error loading dynamically|Failed to fetch|ChunkLoadError|Unable to preload/i

/** Tells the server what broke (shows up in the backend log as "page error"), so a blank page on a phone can be fixed. */
function report(error: Error, path: string) {
  try {
    fetch('/api/client-error', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ path, message: String(error?.message || error).slice(0, 500),
        stack: String(error?.stack || '').slice(0, 1500), ua: navigator.userAgent.slice(0, 200) }),
    }).catch(() => {})
  } catch { /* nothing to do */ }
}

/** One page failing shouldn't blank the whole app: show what happened and a way out. After an update, an app left
 *  open asks for page files that are gone: reload once (not in a loop) to get the new version. */
export default class PageErrorBoundary extends Component<{ children: ReactNode; path: string }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) { return { error } }

  componentDidCatch(error: Error) {
    report(error, this.props.path)
    if (STALE.test(String(error?.message || ''))) {
      try {
        const last = Number(sessionStorage.getItem('hh_stale_reload') || 0)
        if (Date.now() - last > 15_000) {
          sessionStorage.setItem('hh_stale_reload', String(Date.now()))
          window.location.reload()
        }
      } catch { /* no reload loop if storage is off */ }
    }
  }

  componentDidUpdate(prev: { path: string }) {
    if (prev.path !== this.props.path && this.state.error) this.setState({ error: null })   // moved to another page
  }

  render() {
    const e = this.state.error
    if (!e) return this.props.children
    return (
      <div className="mx-auto max-w-xl space-y-3 px-4 py-10">
        <h1 className="text-xl font-semibold text-ink">This page didn't open</h1>
        <p className="text-sm text-muted">HomeHub may have just been updated. Reloading usually fixes it.</p>
        <button className="rounded-control bg-ink px-4 py-2 text-sm font-semibold text-surface" onClick={() => window.location.reload()}>Reload</button>
        <p className="break-words text-xs text-muted">{String(e.message || e).slice(0, 300)}</p>
      </div>
    )
  }
}
