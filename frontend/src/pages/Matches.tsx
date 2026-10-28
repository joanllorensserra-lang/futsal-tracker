import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { StatusBadge, TopBar } from '../components/ui'
import { api, formatDuration, type Match } from '../lib/api'

export default function MatchesPage() {
  const [matches, setMatches] = useState<Match[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const load = () =>
      api.listMatches().then(
        (m) => alive && (setMatches(m), setError(null)),
        (e) => alive && setError(e.message),
      )
    void load()
    // Refresca mientras haya análisis en marcha.
    const t = setInterval(load, 3000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])

  return (
    <>
      <TopBar title="Mis partidos" />
      <main className="page">
        {error && <div className="error">{error}</div>}
        {matches && matches.length === 0 && (
          <div className="empty">
            <p>Todavía no hay partidos.</p>
            <div className="row" style={{ justifyContent: 'center' }}>
              <Link to="/grabar" className="btn primary">Grabar partido</Link>
              <Link to="/analizar" className="btn">Subir vídeo</Link>
            </div>
          </div>
        )}
        <div className="match-list">
          {matches?.map((m) => (
            <Link key={m.id} to={`/partidos/${m.id}`} className="match-card">
              <div
                className="thumb"
                style={m.files.thumb ? { backgroundImage: `url(${api.mediaUrl(m.id, 'thumb')})` } : undefined}
              />
              <div className="info">
                <span className="title">{m.title}</span>
                <span className="small muted">
                  {new Date(m.created_at * 1000).toLocaleDateString('es-ES')}
                  {m.video ? ` · ${formatDuration(m.video.duration)}` : ''}
                </span>
                <div className="row">
                  <StatusBadge status={m.status} />
                  {m.status === 'processing' && <span className="small muted">{Math.round(m.progress * 100)}%</span>}
                </div>
              </div>
            </Link>
          ))}
        </div>
      </main>
    </>
  )
}
