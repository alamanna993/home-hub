import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import '@fontsource/atkinson-hyperlegible-next/400.css'
import '@fontsource/atkinson-hyperlegible-next/500.css'
import '@fontsource/atkinson-hyperlegible-next/600.css'
import '@fontsource/atkinson-hyperlegible-next/700.css'
import '@fontsource/atkinson-hyperlegible-next/400-italic.css'
// Recipe reader only — @font-face files download on first use
import '@fontsource/source-serif-4/400.css'
import '@fontsource/source-serif-4/600.css'
import '@fontsource/source-serif-4/400-italic.css'
import '@fontsource-variable/fraunces/full.css'
import App from './App'
import { AppearanceProvider } from './hooks/useAppearance'
import './index.css'
import './themes.css'

// After a deploy, an app left open still asks for the old page files, which are gone.
// Reload once to pick up the new version instead of showing a broken page.
window.addEventListener('vite:preloadError', (e) => {
  try {
    const last = Number(sessionStorage.getItem('hh_reloaded_at') || 0)
    if (Date.now() - last < 60_000) return
    sessionStorage.setItem('hh_reloaded_at', String(Date.now()))
  } catch { return /* can't remember a reload, so don't risk a reload loop */ }
  e.preventDefault()
  window.location.reload()
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AppearanceProvider>
        <App />
      </AppearanceProvider>
    </BrowserRouter>
  </React.StrictMode>
)
