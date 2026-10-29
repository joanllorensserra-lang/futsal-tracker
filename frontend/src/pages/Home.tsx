import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { Icon } from '../components/ui'
import { api, type Health } from '../lib/api'
import { getServerUrl, isNative, needsServerSetup } from '../lib/platform'

export default function Home() {
  const [health, setHealth] = useState<Health | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!needsServerSetup()) api.health().then(setHealth, () => setError(true))
  }, [])

  // En la app nativa, la primera vez hay que decirle dónde está el ordenador con la IA.
  if (needsServerSetup()) return <Navigate to="/servidor" replace />

  return (
    <main className="page">
      <section className="hero">
        <div className="brand">
          <Icon name="ball" size={18} /> Futsal Tracker
        </div>
        <h2>Graba el partido. La IA sigue el balón.</h2>
        <p>Detección real del balón con YOLO y un encuadre digital que lo sigue sin mover el móvil.</p>
      </section>

      <nav className="menu">
        <Link to="/grabar" className="menu-item primary">
          <div className="icon"><Icon name="record" /></div>
          <div>
            <strong>GRABAR PARTIDO</strong>
            <span>Usa la cámara de este móvil</span>
          </div>
        </Link>
        <Link to="/partidos" className="menu-item">
          <div className="icon"><Icon name="list" /></div>
          <div>
            <strong>MIS PARTIDOS</strong>
            <span>Ver, editar y descargar</span>
          </div>
        </Link>
        <Link to="/analizar" className="menu-item">
          <div className="icon"><Icon name="analyze" /></div>
          <div>
            <strong>ANALIZAR VÍDEO</strong>
            <span>Sube un vídeo ya grabado</span>
          </div>
        </Link>
      </nav>

      <div className="server-status">
        <span className={`dot ${health ? 'ok' : error ? 'err' : ''}`} />
        {health
          ? `Servidor de análisis conectado · ${health.device.startsWith('cuda') ? 'GPU' : health.device.toUpperCase()} · modelo ${health.default_model}`
          : error
            ? isNative ? 'No se encuentra el ordenador. ¿Está en marcha Futsal Tracker y en la misma Wi-Fi?' : 'No se encuentra el servidor de análisis. Arráncalo en el ordenador (ver README).'
            : 'Conectando con el servidor…'}
      </div>
      {isNative && (
        <Link to="/servidor" className="server-status" style={{ textDecoration: 'underline' }}>
          Ordenador: {getServerUrl().replace(/^https?:\/\//, '')} · cambiar
        </Link>
      )}
    </main>
  )
}
