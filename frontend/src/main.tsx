import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import './styles.css'
import Home from './pages/Home'
import RecordPage from './pages/Record'
import MatchesPage from './pages/Matches'
import MatchView from './pages/MatchView'
import SettingsPage from './pages/Settings'
import BallPage from './pages/Ball'
import { isNative } from './lib/platform'

// Service worker: la app funciona sin conexión y activa el aislamiento entre orígenes que
// necesita la IA para usar varios núcleos del procesador.
if ('serviceWorker' in navigator && !isNative && import.meta.env.PROD) {
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).then(() => {
    if (!crossOriginIsolated && navigator.serviceWorker.controller === null && !sessionStorage.getItem('sw-reloaded')) {
      sessionStorage.setItem('sw-reloaded', '1')
      navigator.serviceWorker.ready.then(() => location.reload())
    }
  })
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <div className="app">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/grabar" element={<RecordPage />} />
          <Route path="/partidos" element={<MatchesPage />} />
          <Route path="/partidos/:id" element={<MatchView />} />
          <Route path="/ajustes" element={<SettingsPage />} />
          <Route path="/balon" element={<BallPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
    </BrowserRouter>
  </React.StrictMode>,
)
