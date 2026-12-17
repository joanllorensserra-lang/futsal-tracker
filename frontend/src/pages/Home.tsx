import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Icon } from '../components/ui'
import { errorText, formatBytes } from '../lib/format'
import { isIOS, isNative, isStandalone } from '../lib/platform'
import { ballProfile } from '../lib/ballprofile'
import { newId, store } from '../lib/store'

export default function Home() {
  const navigate = useNavigate()
  const fileRef = useRef<HTMLInputElement>(null)
  const [space, setSpace] = useState<{ usage: number; quota: number } | null>(null)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ball, setBall] = useState<string | null>(null)
  useEffect(() => {
    void ballProfile.get().then((p) => setBall(p?.thumb ?? null))
  }, [])

  useEffect(() => {
    store.estimate().then(setSpace, () => undefined)
  }, [])

  const importVideo = async (file: File) => {
    setImporting(true)
    setError(null)
    try {
      await store.persist()
      const id = newId()
      await store.putChunk(id, 0, file)
      await store.saveMatch({
        id,
        title: file.name.replace(/\.[^.]+$/, ''),
        createdAt: file.lastModified || Date.now(),
        mime: file.type || 'video/mp4',
        chunks: 1,
        bytes: file.size,
        duration: 0,
        width: 0,
        height: 0,
        source: 'imported',
        finished: true,
        analysis: null,
      })
      navigate(`/partidos/${id}`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setImporting(false)
    }
  }

  return (
    <main className="page">
      <section className="hero">
        <div className="brand">
          <Icon name="ball" size={18} /> Futsal Tracker
        </div>
        <h2>Graba el partido. La IA sigue el balón.</h2>
        <p>Todo en este móvil: sin servidor y sin conexión. Grabas toda la pista y después la app crea el vídeo que sigue el balón.</p>
      </section>

      <nav className="menu">
        <Link to="/grabar" className="menu-item primary">
          <div className="icon"><Icon name="record" /></div>
          <div>
            <strong>GRABAR PARTIDO</strong>
            <span>Con la gran angular de este móvil</span>
          </div>
        </Link>
        <Link to="/balon" className="menu-item">
          <div className="icon">{ball ? <img src={ball} alt="" className="menu-ball" /> : <Icon name="ball" />}</div>
          <div>
            <strong>FOTO DEL BALÓN</strong>
            <span>{ball ? 'Guardada: la IA reconoce vuestro balón' : 'Para que la IA reconozca mejor vuestro balón'}</span>
          </div>
        </Link>
        <Link to="/partidos" className="menu-item">
          <div className="icon"><Icon name="list" /></div>
          <div>
            <strong>MIS PARTIDOS</strong>
            <span>Analizar, ver y exportar</span>
          </div>
        </Link>
        <button className="menu-item" onClick={() => fileRef.current?.click()} disabled={importing}>
          <div className="icon"><Icon name="upload" /></div>
          <div>
            <strong>{importing ? 'IMPORTANDO…' : 'IMPORTAR VÍDEO'}</strong>
            <span>Un partido ya grabado (Fotos o Archivos)</span>
          </div>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="video/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void importVideo(f)
          }}
        />
      </nav>

      {error && <div className="error">{error}</div>}

      {isIOS && !isStandalone && !isNative && (
        <div className="notice">
          Para usarla como una app: pulsa <b>Compartir</b> → <b>Añadir a pantalla de inicio</b> y ábrela desde el icono.
        </div>
      )}

      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small muted">
          {space ? `Espacio usado: ${formatBytes(space.usage)} de ${formatBytes(space.quota)} disponibles` : ''}
        </span>
        <Link to="/ajustes" className="btn small"><Icon name="settings" size={18} /> Ajustes</Link>
      </div>
    </main>
  )
}
